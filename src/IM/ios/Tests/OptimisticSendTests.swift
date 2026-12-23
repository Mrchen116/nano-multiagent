import GRDB
import XCTest
@testable import NanoIM

@MainActor
final class OptimisticSendTests: XCTestCase {
    private let origin = URL(string: "https://im.example.test")!
    private let user = AuthUser(
        id: "user",
        username: "user",
        display_name: "User",
        owner_id: "user",
        locale: "en",
        membership_status: "active",
        is_company_admin: false,
        owned_node_ids: [],
        created_at: "now"
    )
    private var rootDir: URL!

    override func setUpWithError() throws {
        rootDir = FileManager.default.temporaryDirectory.appendingPathComponent("optimistic-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: rootDir, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        if FileManager.default.fileExists(atPath: rootDir.path) {
            try? FileManager.default.removeItem(at: rootDir)
        }
    }

    // MARK: - GRDB v11 -> v12 Migration & Ordering

    func testSchemaV12MigratesV11PendingSendsAndPersistsThreadAndFailureMetadataInOrder() async throws {
        let location = ChatStorageLocation.directory(rootDir.appendingPathComponent("db", isDirectory: true))
        let partition = ChatPartition(origin: origin, userID: user.id)
        let legacyAttemptRoot = rootDir.appendingPathComponent("legacy", isDirectory: true)

        // Open once to build current schema, then simulate an existing v11 database lacking v12 columns.
        let initial = try ChatRepository.open(partition, location: location, legacyAttemptRoot: legacyAttemptRoot)
        try await initial.close()

        let rawQueue = try DatabaseQueue(path: location.databaseURL.path)
        try await rawQueue.write { db in
            try db.execute(sql: "DROP TABLE pending_sends")
            try db.execute(sql: """
                CREATE TABLE pending_sends(
                    conversation_id TEXT NOT NULL,
                    source_message_id TEXT NOT NULL DEFAULT '',
                    attempt_key TEXT NOT NULL,
                    content TEXT NOT NULL,
                    attachments_json TEXT NOT NULL,
                    request_body BLOB NOT NULL,
                    created_at TEXT,
                    last_error TEXT,
                    updated_at TEXT,
                    reply_json BLOB,
                    PRIMARY KEY(conversation_id, source_message_id, attempt_key));
                INSERT INTO pending_sends(conversation_id, source_message_id, attempt_key, content, attachments_json, request_body, created_at, updated_at)
                VALUES('chat', '', 'k-older', 'first legacy', '[]', X'7B7D', '2026-05-01T00:00:01Z', '2026-05-01T00:00:01Z');
                DELETE FROM grdb_migrations WHERE identifier IN ('v12_pending_sends_outbox', 'v14_default_emoji_stickers');
                INSERT OR REPLACE INTO cache_meta(key, value) VALUES('schema.version', '11');
                """)
        }
        try rawQueue.close()

        // Reopen with v12 migrator and verify idempotent upgrade + row preservation + ordering.
        let migrated = try ChatRepository.open(partition, location: location, legacyAttemptRoot: legacyAttemptRoot)
        let context = try await migrated.writeContext()
        var threadDraft = PendingSend(
            key: "k-thread-1",
            content: "thread reply",
            attachments: [],
            requestBody: Data("{}".utf8),
            reply: nil,
            threadRootMessageID: "root-1",
            createdAt: "2026-05-01T00:00:02Z"
        )
        threadDraft.failureKind = "non_retryable"
        threadDraft.lastError = "Quoted message missing"
        threadDraft.errorCode = "reply_target_not_found"
        try await migrated.upsertPending(SendAttempt(conversationID: "chat", sourceMessageID: nil, draft: threadDraft), write: context)

        let attempts = try await migrated.pendingAttempts()
        XCTAssertEqual(attempts.map { $0.draft.key }, ["k-older", "k-thread-1"])
        XCTAssertNil(attempts[0].draft.threadRootMessageID)
        XCTAssertEqual(attempts[1].draft.threadRootMessageID, "root-1")
        XCTAssertEqual(attempts[1].draft.failureKind, "non_retryable")
        XCTAssertEqual(attempts[1].draft.lastError, "Quoted message missing")
        XCTAssertEqual(attempts[1].draft.errorCode, "reply_target_not_found")
        try await migrated.close()
    }

    // MARK: - 0ms Enqueue, FIFO Ordering, Skip-Failed, Concurrent Thread Scope & Timeouts

    func testEnqueueIsImmediateFifoSkipsFailedItemsAndUsesBoundedTimeouts() async throws {
        let transport = OptimisticTransport(user: user)
        await transport.setPostGate(forContent: "m1")
        let (store, _) = try await makeStore(transport: transport, type: "group")

        store.composer.drafts["chat"] = "m1"
        let k1 = try XCTUnwrap(store.enqueueSend("chat"))
        // 0ms composer release and immediate tail bubble before any network response.
        XCTAssertEqual(store.composer.drafts["chat"], "")
        XCTAssertEqual(store.optimisticTail(conversationID: "chat").map(\.key), [k1])

        store.composer.drafts["chat"] = "m2"
        let k2 = try XCTUnwrap(store.enqueueSend("chat"))
        XCTAssertEqual(store.composer.drafts["chat"], "")
        XCTAssertEqual(store.optimisticTail(conversationID: "chat").map(\.key), [k1, k2])

        // Thread reply uses an independent scope so it does not wait behind main-chat m1.
        let kt = try XCTUnwrap(store.enqueueThreadSend("chat", rootID: "root-1", text: "t1"))

        await transport.waitForPosted(count: 2)
        let firstWave = await transport.postedContents()
        XCTAssertEqual(Set(firstWave), Set(["m1", "t1"]))
        let timeouts = await transport.recordedTimeouts()
        XCTAssertTrue(timeouts.allSatisfy { $0 == IMClient.sendMessageTimeout })

        // Release m1 with a 503 failure -> lookup runs with 8s timeout (returns 404) -> m1 fails, m2 proceeds unblocked!
        await transport.releasePost(forContent: "m1", status: 503)
        await transport.waitForPosted(count: 3)
        let allPosted = await transport.postedContents()
        XCTAssertEqual(allPosted.filter { $0 == "m1" || $0 == "m2" }, ["m1", "m2"])
        let lookupTimeouts = await transport.recordedLookupTimeouts()
        XCTAssertEqual(lookupTimeouts, [IMClient.lookupAttemptTimeout])

        // Wait briefly for m2 & t1 convergence.
        try await waitUntil { store.outbox.optimisticMessages.count == 1 && store.outbox.optimisticMessages[0].state == .failedRetryable }
        XCTAssertEqual(store.outbox.optimisticMessages[0].key, k1)
        XCTAssertTrue(store.outbox.hasFailedSends("chat"))
        XCTAssertEqual(store.outbox.liveThreadConfirmations["chat::root-1"]?.first?.content, "t1")
        _ = kt
        store.resetProjection()
    }

    // MARK: - In-Place WS Echo Convergence (Main + Thread, Zero threadRevision Bump)

    func testOwnWebSocketEchoConvergesInPlaceWithoutBumpingThreadRevision() async throws {
        let transport = OptimisticTransport(user: user)
        await transport.setPostGate(forContent: "thread hello")
        let (store, _) = try await makeStore(transport: transport, type: "group")
        store.openThreadRoot = "root-1"
        let initialRevision = store.threadRevision

        let key = try XCTUnwrap(store.enqueueThreadSend("chat", rootID: "root-1", text: "thread hello"))
        await transport.waitForPosted(count: 1)

        // WS message.created echo arrives BEFORE HTTP 201 returns.
        let echo = UserEvent(
            op: "event",
            event_type: "message.created",
            event_id: 101,
            conversation_id: "chat",
            data: .object([
                "conversation_id": .string("chat"),
                "message_id": .string("srv-thread-1"),
                "thread_root_message_id": .string("root-1"),
                "sender_user_id": .string(user.id),
                "sender_type": .string("user"),
                "content": .string("thread hello"),
                "client_idempotency_key": .string(key),
                "delivery_status": .string("sent"),
                "created_at": .string("2026-05-01T00:00:05Z"),
            ]),
            notification_hint: nil
        )
        await store.consume(echo)

        XCTAssertEqual(store.threadRevision, initialRevision, "in-place thread echo convergence must not trigger full reload")
        XCTAssertTrue(store.optimisticTail(conversationID: "chat", threadRootID: "root-1").isEmpty)
        let confirmed = try XCTUnwrap(store.outbox.liveThreadConfirmations["chat::root-1"]?.first)
        XCTAssertEqual(confirmed.id, "srv-thread-1")
        XCTAssertEqual(store.outbox.visualKey(for: confirmed), key)

        // Verify ThreadReplyWindow merges in-place without duplicating.
        var window = ThreadReplyWindow()
        window.upsertLiveReply(confirmed)
        window.upsertLiveReply(confirmed)
        XCTAssertEqual(window.items.map(\.id), ["srv-thread-1"])

        await transport.releasePost(forContent: "thread hello", status: 201)
        store.resetProjection()
    }

    // MARK: - DM Send-vs-Leave Barrier

    func testDmSendBarrierDefersDiscardOnImmediateLeaveUntilSendSettles() async throws {
        let transport = OptimisticTransport(user: user)
        await transport.setPostGate(forContent: "dm with card")
        let (store, _) = try await makeStore(transport: transport, type: "direct")
        store.selectedID = "chat"

        // Record a confirmed watermark so leave() would normally call discardInteractionBackground.
        let revision = await store.client.session.revision()
        _ = try await store.client.session.noteDraftSaved("chat", updatedAt: "2026-05-01T00:00:01Z", userID: user.id, revision: revision)
        await store.interactionDrafts.prepare()

        store.composer.drafts["chat"] = "dm with card"
        _ = try XCTUnwrap(store.enqueueSend("chat"))
        await transport.waitForPosted(count: 1)

        // User switches away immediately while DM send is in flight -> discard MUST be deferred!
        store.selectedID = "other"
        try await Task.sleep(for: .milliseconds(40))
        let discardsDuringSend = await transport.discardCount()
        XCTAssertEqual(discardsDuringSend, 0)

        // Once the DM send settles, the deferred leave discard fires cleanly.
        await transport.releasePost(forContent: "dm with card", status: 201)
        try await waitUntil { await transport.discardCount() == 1 }
        store.resetProjection()
    }

    // MARK: - Backend Error Matrix & Re-edit Sanitization

    func testErrorMatrixClassifiesDissolvedPrivateThreadGoneAndReplyNotFound() async throws {
        // 1. 409 conversation_dissolved -> clears outbox without revoking conversation.
        do {
            let transport = OptimisticTransport(user: user)
            await transport.setNextError(status: 409, code: "conversation_dissolved", detail: "Conversation dissolved")
            let (store, _) = try await makeStore(transport: transport, type: "group")
            store.composer.drafts["chat"] = "bye"
            await store.send("chat")
            XCTAssertTrue(store.outbox.optimisticMessages.isEmpty)
            XCTAssertFalse(store.access.revokedChats.contains("chat"))
            store.resetProjection()
        }

        // 2. 403 agent_project_restricted -> clears outbox without revoking DM history.
        do {
            let transport = OptimisticTransport(user: user)
            await transport.setNextError(status: 403, code: "agent_project_restricted", detail: "Restricted")
            let (store, _) = try await makeStore(transport: transport, type: "direct")
            store.composer.drafts["chat"] = "hi"
            await store.send("chat")
            XCTAssertTrue(store.outbox.optimisticMessages.isEmpty)
            XCTAssertFalse(store.access.revokedChats.contains("chat"))
            store.resetProjection()
        }

        // 3. 404 thread root not found -> clears ONLY thread scope and marks thread unavailable.
        do {
            let transport = OptimisticTransport(user: user)
            await transport.setNextError(status: 404, code: nil, detail: "thread root not found")
            let (store, _) = try await makeStore(transport: transport, type: "group")
            _ = store.enqueueThreadSend("chat", rootID: "gone-root", text: "reply")
            try await waitUntil { store.outbox.unavailableThreadRoots.contains("gone-root") }
            XCTAssertTrue(store.optimisticTail(conversationID: "chat", threadRootID: "gone-root").isEmpty)
            XCTAssertFalse(store.access.revokedChats.contains("chat"))
            store.resetProjection()
        }

        // 4. 404 reply target not found -> non-retryable, Re-edit strips invalid replyTo and keeps valid attachments.
        do {
            let transport = OptimisticTransport(user: user)
            await transport.setNextError(status: 404, code: nil, detail: "reply target not found")
            let (store, _) = try await makeStore(transport: transport, type: "group")
            let att = ChatAttachment(url: "/im/v1/uploads/keep.png", content_type: "image/png", file_name: "keep.png")
            store.setReply("chat", ChatReply(message_id: "deleted-msg", sender: ActorRef(type: "user", id: "u2"), content: "old", attachments: []))
            store.uploads.attachments["chat"] = [att]
            store.composer.drafts["chat"] = "with quote"
            await store.send("chat")
            let failed = try XCTUnwrap(store.outbox.optimisticMessages.first)
            XCTAssertEqual(failed.state, .failedNonRetryable)
            XCTAssertEqual(failed.errorCode, "reply_target_not_found")
            XCTAssertTrue(store.outbox.hasFailedSends("chat"))

            store.applyReeditToMainComposer(failed.key)
            XCTAssertTrue(store.outbox.optimisticMessages.isEmpty)
            XCTAssertFalse(store.outbox.hasFailedSends("chat"))
            XCTAssertEqual(store.composer.drafts["chat"], "with quote")
            XCTAssertNil(store.composer.replies["chat"])
            XCTAssertEqual(store.uploads.attachments["chat"]?.map(\.url), [att.url])
            store.resetProjection()
        }
    }

    func testRequestTimeoutCancelsStalledTokenRefreshWaitWithoutHanging() async throws {
        let transport = OptimisticTransport(user: user)
        await transport.setRefreshDelay(5.0)
        let vault = LockedMemoryCredentials()
        try vault.save(StoredSession(refresh_token: "ref", user: user))
        let disk = SendAttemptStore(directory: rootDir.appendingPathComponent("attempts-\(UUID().uuidString)", isDirectory: true))
        let session = Session(baseURL: origin, transport: transport, credentials: vault, sendAttempts: disk)
        // Cold start: access token is nil, so request triggers single-flight /im/v1/auth/refresh.
        let started = Date()
        do {
            _ = try await session.request(path: "/im/v1/conversations/chat", method: "GET", timeout: 0.15)
            XCTFail("Expected URLError(.timedOut)")
        } catch let err as URLError {
            XCTAssertEqual(err.code, .timedOut)
            XCTAssertLessThan(Date().timeIntervalSince(started), 1.0, "withRequestTimeout must not block on stalled refresh()")
        }
    }

    func testDrainLiveThreadConfirmationsPreventsStaleReplayAndBumpsSeqOnHttp201AfterWs() async throws {
        let transport = OptimisticTransport(user: user)
        let (store, _) = try await makeStore(transport: transport, type: "group")
        let scopeKey = "chat::root-1"

        // Send a thread reply and confirm via WS echo first, then via HTTP 201 with updated fields.
        await transport.setPostGate(forContent: "reply-1")
        _ = store.enqueueThreadSend("chat", rootID: "root-1", text: "reply-1", reply: nil)
        await transport.waitForPosted(count: 1)
        let item = try XCTUnwrap(store.outbox.optimisticMessages.first)
        let seqBefore = store.outbox.liveThreadConfirmationSeq[scopeKey] ?? 0

        let wsEcho = UserEvent(
            op: "event",
            event_type: "message.created",
            event_id: 99,
            conversation_id: "chat",
            data: .object([
                "conversation_id": .string("chat"),
                "message_id": .string("srv-1"),
                "thread_root_message_id": .string("root-1"),
                "sender_user_id": .string(user.id),
                "sender_type": .string("user"),
                "content": .string("reply-1"),
                "client_idempotency_key": .string(item.key),
                "delivery_status": .string("sent"),
                "created_at": .string("2026-05-01T00:00:11Z"),
            ]),
            notification_hint: nil
        )
        await store.consume(wsEcho)

        let seqAfterWs = store.outbox.liveThreadConfirmationSeq[scopeKey] ?? 0
        XCTAssertEqual(seqAfterWs, seqBefore + 1)
        let drainedWs = store.outbox.drainLiveThreadConfirmations(scopeKey: scopeKey)
        XCTAssertEqual(drainedWs.map(\.id), ["srv-1"])
        // Draining consumes entries so reopening the thread never replays stale messages.
        XCTAssertTrue(store.outbox.drainLiveThreadConfirmations(scopeKey: scopeKey).isEmpty)

        // Release HTTP 201 for the same message.id -> seq MUST still increment so ThreadView updates in place.
        await transport.releasePost(forContent: "reply-1", status: 201)
        try await waitUntil { (store.outbox.liveThreadConfirmationSeq[scopeKey] ?? 0) > seqAfterWs }
        let drainedHttp = store.outbox.drainLiveThreadConfirmations(scopeKey: scopeKey)
        XCTAssertEqual(drainedHttp.map(\.id), ["srv-1"])
        XCTAssertTrue(store.outbox.drainLiveThreadConfirmations(scopeKey: scopeKey).isEmpty)
        store.resetProjection()
    }

    func testRetryLookupFailureRunsSingleLookupInsteadOfDuplicate() async throws {
        let transport = OptimisticTransport(user: user)
        await transport.setNextError(status: 504, code: nil, detail: "gateway timeout")
        let (store, _) = try await makeStore(transport: transport, type: "group")

        store.composer.drafts["chat"] = "retry-once"
        await store.send("chat")
        let failed = try XCTUnwrap(store.outbox.optimisticMessages.first)
        XCTAssertEqual(failed.state, .failedRetryable)
        let lookupsAfterInitialFail = await transport.recordedLookupTimeouts().count
        XCTAssertEqual(lookupsAfterInitialFail, 1)

        // Now make lookup itself fail with 503; manual Retry must run ONLY ONE lookup (not two).
        await transport.setLookupStatus(503)
        store.retryOptimistic(failed.key)
        try await waitUntil { store.outbox.optimisticMessages.first?.state == .failedRetryable }
        let lookupsAfterRetryFail = await transport.recordedLookupTimeouts().count
        XCTAssertEqual(lookupsAfterRetryFail - lookupsAfterInitialFail, 1, "Pre-POST retry lookup error must not trigger duplicate lookup")
        store.resetProjection()
    }

    // MARK: - Immediate Attempt Persistence While Preceding POST Hangs (#01-iOS + R1-R3)

    func testQueuedMainAndThreadSendsPersistImmediatelyWhileFirstPostHangsIncludingStickerAndUnuploadedPhoto() async throws {
        let slacking = MessageSticker(pack_id: DefaultEmojiCatalog.defaultStickerPackID, sticker_id: "slacking")

        // 1. Degraded / Session handoff storage: main chat + thread (with sticker & unuploaded photo)
        do {
            let transport = OptimisticTransport(user: user)
            await transport.setPostGate(forContent: "m1")
            await transport.setPostGate(forContent: "t1")
            let (store, session) = try await makeStore(transport: transport, type: "group")
            let revision = await session.revision()

            // Main chat: m1 hangs in POST /messages; m2 (text) and m3 (sticker) queue behind m1.
            store.composer.drafts["chat"] = "m1"
            let k1 = try XCTUnwrap(store.enqueueSend("chat"))
            await transport.waitForPosted(count: 1)

            store.composer.drafts["chat"] = "m2"
            let k2 = try XCTUnwrap(store.enqueueSend("chat"))
            let k3 = try XCTUnwrap(store.enqueueStickerSend("chat", sticker: slacking))

            // Thread scope: t1 hangs in POST /messages; kt2 (thread sticker) and kt3 (thread reply with unuploaded DraftPhoto) queue behind t1.
            let kt1 = try XCTUnwrap(store.enqueueThreadSend("chat", rootID: "root-1", text: "t1"))
            await transport.waitForPosted(count: 2)

            let kt2 = try XCTUnwrap(store.enqueueThreadStickerSend("chat", rootID: "root-1", sticker: slacking))
            let unuploadedPhoto = DraftPhoto(data: Data("thread-photo-bytes".utf8), fileName: "thread.jpg", contentType: "image/jpeg")
            XCTAssertNil(unuploadedPhoto.uploaded)
            let kt3 = try XCTUnwrap(store.enqueueThreadSend("chat", rootID: "root-1", text: "t3 with photo", photos: [unuploadedPhoto]))

            // While m1 and t1 are STILL hanging (only 2 POST /messages sent total), all 6 attempts MUST finish persisting!
            try await waitUntil(timeout: 3.0) {
                let saved = (try? await session.loadSendAttempts(userID: self.user.id, revision: revision)) ?? []
                return saved.count == 6
            }
            let postedWhileHanging = await transport.postedContents()
            XCTAssertEqual(Set(postedWhileHanging), Set(["m1", "t1"]), "Queued items must not POST while head-of-line request hangs")
            let uploadsWhileHanging = await transport.uploadCount()
            XCTAssertEqual(uploadsWhileHanging, 1, "Queued thread photo must upload immediately without waiting on t1 POST")

            let saved = try await session.loadSendAttempts(userID: user.id, revision: revision)
            let byKey = Dictionary(uniqueKeysWithValues: saved.map { ($0.draft.key, $0.draft) })
            XCTAssertNotNil(byKey[k1]?.requestBody)
            XCTAssertEqual(byKey[k2]?.content, "m2")
            XCTAssertNotNil(byKey[k2]?.requestBody)
            XCTAssertEqual(byKey[k3]?.sticker, slacking)
            XCTAssertNotNil(byKey[k3]?.requestBody)
            XCTAssertEqual(byKey[kt1]?.threadRootMessageID, "root-1")
            XCTAssertEqual(byKey[kt2]?.threadRootMessageID, "root-1")
            XCTAssertEqual(byKey[kt2]?.sticker, slacking)
            XCTAssertNotNil(byKey[kt2]?.requestBody)
            XCTAssertEqual(byKey[kt3]?.threadRootMessageID, "root-1")
            XCTAssertEqual(byKey[kt3]?.attachments.map(\.url), ["/im/v1/uploads/u1"])
            XCTAssertNotNil(byKey[kt3]?.requestBody)

            // Simulate sudden app termination and cold restart: every queued item restores in exact enqueue order without auto-resending.
            store.resetProjection()
            await transport.releasePost(forContent: "m1", status: 503)
            await transport.releasePost(forContent: "t1", status: 503)

            let restored = ChatStore(client: IMClient(baseURL: origin, session: session), user: user)
            restored.inbox.conversations = store.inbox.conversations
            await restored.restoreAttempts()
            XCTAssertEqual(restored.optimisticTail(conversationID: "chat", threadRootID: nil).map(\.key), [k1, k2, k3])
            XCTAssertEqual(restored.optimisticTail(conversationID: "chat", threadRootID: "root-1").map(\.key), [kt1, kt2, kt3])

            let postsBeforeRecover = await transport.postedContents().count
            await restored.recoverPending("chat")
            let postsAfterRecover = await transport.postedContents().count
            XCTAssertEqual(postsAfterRecover, postsBeforeRecover, "Cold restart recovery must only run read-only lookups, never auto-POST")
            restored.resetProjection()
        }

        // 2. GRDB SQLite repository storage: queued items also persist immediately into pending_sends in exact enqueue order.
        do {
            let transport = OptimisticTransport(user: user)
            await transport.setPostGate(forContent: "sql-1")
            await transport.setPostGate(forContent: "sql-t1")
            let (store, session) = try await makeStore(transport: transport, type: "group")
            let partition = ChatPartition(origin: origin, userID: user.id)
            let dbDir = rootDir.appendingPathComponent("sql-immediate-\(UUID().uuidString)", isDirectory: true)
            let controller = ChatStorageController(client: store.client, opener: { part, loc in
                try ChatRepository.open(part, location: loc, legacyAttemptRoot: dbDir.appendingPathComponent("legacy"))
            }) { _ in ChatStorageLocation.directory(dbDir.appendingPathComponent("partition", isDirectory: true)) }
            await controller.activate(partition)
            let sqlStore = ChatStore(client: IMClient(baseURL: origin, session: session), user: user, controller: controller)
            let repo = try XCTUnwrap(sqlStore.repository)
            let ctx = try await repo.writeContext()
            _ = try await repo.applySnapshot(store.inbox.conversations, maxEventID: 1, snapshotSeq: ctx.snapshotSeq + 1, write: ctx)
            await sqlStore.loadSeed()

            sqlStore.composer.drafts["chat"] = "sql-1"
            let s1 = try XCTUnwrap(sqlStore.enqueueSend("chat"))
            let st1 = try XCTUnwrap(sqlStore.enqueueThreadSend("chat", rootID: "root-sql", text: "sql-t1"))
            await transport.waitForPosted(count: 2)

            sqlStore.composer.drafts["chat"] = "sql-2"
            let s2 = try XCTUnwrap(sqlStore.enqueueSend("chat"))
            let s3 = try XCTUnwrap(sqlStore.enqueueStickerSend("chat", sticker: slacking))
            let st2 = try XCTUnwrap(sqlStore.enqueueThreadStickerSend("chat", rootID: "root-sql", sticker: slacking))

            try await waitUntil(timeout: 3.0) {
                let rows = (try? await repo.pendingAttempts()) ?? []
                return rows.count == 5
            }
            let persistedKeys = try await repo.pendingAttempts().map(\.draft.key)
            XCTAssertEqual(persistedKeys, [s1, st1, s2, s3, st2])

            sqlStore.resetProjection()
            await transport.releasePost(forContent: "sql-1", status: 503)
            await transport.releasePost(forContent: "sql-t1", status: 503)
            try await repo.close()
            store.resetProjection()
        }
    }

    // MARK: - Helpers

    private func makeStore(transport: OptimisticTransport, type: String) async throws -> (ChatStore, Session) {
        let vault = LockedMemoryCredentials()
        try vault.save(StoredSession(refresh_token: "ref", user: user))
        let disk = SendAttemptStore(directory: rootDir.appendingPathComponent("attempts-\(UUID().uuidString)", isDirectory: true))
        let session = Session(baseURL: origin, transport: transport, credentials: vault, sendAttempts: disk)
        _ = try await session.restore()
        let store = ChatStore(client: IMClient(baseURL: origin, session: session), user: user)
        store.inbox.conversations = [
            Conversation(
                id: "chat",
                title: "Chat",
                participants: [ActorRef(type: "user", id: user.id, display_name: user.display_name, user_id: user.id)],
                participant_ids: [user.id],
                type: type,
                direct_kind: type == "direct" ? "agent" : nil,
                owner_id: user.id,
                creator_id: user.id,
                is_pinned: false,
                is_muted: false,
                unread_count: 0,
                last_message_preview: nil,
                last_message_sender_name: nil,
                last_message_card: nil,
                last_message_system_notice: nil,
                last_message_at: nil,
                created_at: "2026-05-01T00:00:00Z",
                run_state: nil,
                source_agent_id: nil,
                source_node_id: nil,
                external_source: nil,
                external_chat_id: nil,
                visibility: nil,
                dissolved_at: nil,
                is_member: true,
                can_write: true,
                write_blocked_reason: nil,
                is_observer: false,
                can_change_visibility: nil,
                execution_cleanup_revision: 0
            )
        ]
        return (store, session)
    }

    private func waitUntil(timeout: TimeInterval = 2.0, _ condition: @escaping @MainActor () async -> Bool) async throws {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if await condition() { return }
            try await Task.sleep(for: .milliseconds(15))
        }
        XCTFail("Timed out waiting for condition")
    }
}

private actor OptimisticTransport: HTTPTransport {
    let user: AuthUser
    private var posted: [(content: String, key: String, timeout: TimeInterval)] = []
    private var lookupTimeouts: [TimeInterval] = []
    private var discards = 0
    private var gatedContents: Set<String> = []
    private var postGates: [String: CheckedContinuation<Int, Never>] = [:]
    private var postedWaiters: [(Int, CheckedContinuation<Void, Never>)] = []
    private var nextError: (status: Int, code: String?, detail: String)?
    private var refreshDelay: TimeInterval = 0
    private var lookupStatus: Int = 404
    private var msgCounter = 0
    private var uploads = 0

    init(user: AuthUser) { self.user = user }

    func setPostGate(forContent content: String) { gatedContents.insert(content) }
    func setNextError(status: Int, code: String?, detail: String) { nextError = (status, code, detail) }
    func setRefreshDelay(_ seconds: TimeInterval) { refreshDelay = seconds }
    func setLookupStatus(_ status: Int) { lookupStatus = status }
    func postedContents() -> [String] { posted.map(\.content) }
    func recordedTimeouts() -> [TimeInterval] { posted.map(\.timeout) }
    func recordedLookupTimeouts() -> [TimeInterval] { lookupTimeouts }
    func discardCount() -> Int { discards }
    func uploadCount() -> Int { uploads }

    func waitForPosted(count: Int) async {
        if posted.count >= count { return }
        await withCheckedContinuation { cont in
            postedWaiters.append((count, cont))
        }
    }

    func releasePost(forContent content: String, status: Int) {
        gatedContents.remove(content)
        postGates.removeValue(forKey: content)?.resume(returning: status)
    }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let url = request.url!
        let path = url.path
        let method = request.httpMethod ?? "GET"

        if path == "/im/v1/auth/refresh" {
            if refreshDelay > 0 {
                try await Task.sleep(nanoseconds: UInt64(refreshDelay * 1_000_000_000))
            }
            let pair = TokenPair(access_token: "tok", refresh_token: "ref", user: user)
            let data = try pair.responseFixture()
            return (data, HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }

        if path.hasSuffix("/interaction-background/discard") {
            discards += 1
            return (Data(#"{"discarded_through":"2026-05-01T00:00:01Z"}"#.utf8),
                    HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }

        if path == "/im/v1/uploads" && method == "POST" {
            uploads += 1
            let att = ChatAttachment(url: "/im/v1/uploads/u\(uploads)", content_type: "image/jpeg", file_name: "p\(uploads).jpg")
            let data = try JSONEncoder().encode(att)
            return (data, HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }

        if path.contains("/message-attempts/") {
            lookupTimeouts.append(request.timeoutInterval)
            return (Data(#"{"detail":"not found"}"#.utf8),
                    HTTPURLResponse(url: url, statusCode: lookupStatus, httpVersion: nil, headerFields: nil)!)
        }

        if path.hasSuffix("/messages") && method == "POST" {
            let key = request.value(forHTTPHeaderField: "Idempotency-Key") ?? ""
            let bodyJSON = (try? JSONDecoder().decode(JSONValue.self, from: request.httpBody ?? Data())) ?? .null
            let content = bodyJSON["content"].stringValue ?? ""
            let threadRoot = bodyJSON["thread_root_message_id"].stringValue
            let sticker: MessageSticker? = {
                guard let packID = bodyJSON["sticker"]["pack_id"].stringValue,
                      let stickerID = bodyJSON["sticker"]["sticker_id"].stringValue else { return nil }
                return MessageSticker(pack_id: packID, sticker_id: stickerID)
            }()
            posted.append((content: content, key: key, timeout: request.timeoutInterval))
            let ready = postedWaiters.filter { posted.count >= $0.0 }
            postedWaiters.removeAll { posted.count >= $0.0 }
            ready.forEach { $0.1.resume() }

            var status = 201
            if gatedContents.contains(content) {
                status = await withCheckedContinuation { cont in
                    postGates[content] = cont
                }
            }
            if let err = nextError {
                nextError = nil
                var detailObj: [String: Any] = ["message": err.detail]
                if let code = err.code { detailObj["code"] = code }
                let payload: [String: Any] = err.code != nil ? ["detail": detailObj] : ["detail": err.detail]
                let data = try JSONSerialization.data(withJSONObject: payload)
                return (data, HTTPURLResponse(url: url, statusCode: err.status, httpVersion: nil, headerFields: nil)!)
            }
            if status >= 400 {
                return (Data(#"{"detail":"temporary error"}"#.utf8),
                        HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)!)
            }
            msgCounter += 1
            let msg = ChatMessage(
                id: "srv-\(msgCounter)",
                conversation_id: "chat",
                sender: ActorRef(type: "user", id: user.id, display_name: user.display_name, user_id: user.id),
                sender_user_id: user.id,
                sender_type: "user",
                content: content,
                sticker: sticker,
                attachments: [],
                delivery_status: "sent",
                created_at: "2026-05-01T00:00:1\(msgCounter)Z",
                thread_root_message_id: threadRoot,
                client_idempotency_key: key
            )
            let data = try wireFixture(msg)
            return (data, HTTPURLResponse(url: url, statusCode: 201, httpVersion: nil, headerFields: nil)!)
        }

        if path == "/im/v1/conversations/chat" {
            let obj: [String: Any] = [
                "id": "chat",
                "title": "Chat",
                "participants": [["type": "user", "id": user.id, "display_name": user.display_name, "user_id": user.id]],
                "participant_ids": [user.id],
                "type": "group",
                "owner_id": user.id,
                "creator_id": user.id,
                "is_pinned": false,
                "is_muted": false,
                "unread_count": 0,
                "created_at": "2026-05-01T00:00:00Z",
                "can_write": false,
            ]
            let data = try JSONSerialization.data(withJSONObject: obj)
            return (data, HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!)
        }

        return (Data("{}".utf8), HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }
}
