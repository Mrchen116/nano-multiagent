import XCTest
import GRDB
@testable import NanoIM

/// Repository-level contracts: the store is the durable truth, so these tests talk to SQLite
/// through `ChatRepository` only (no stub transport) and assert what a restart would read.
final class ChatRepositoryTests: XCTestCase {
    private var root: URL!
    private let origin = URL(string: "https://im.example.test")!
    private var partition: ChatPartition { ChatPartition(origin: origin, userID: "user") }
    private var legacyRoot: URL { root.appendingPathComponent("legacy", isDirectory: true) }

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    }
    override func tearDownWithError() throws {
        if let root, FileManager.default.fileExists(atPath: root.path) { try FileManager.default.removeItem(at: root) }
    }

    // MARK: - Migration

    func testSchemaMigrationIsIdempotent() async throws {
        let first = try open()
        let seed = try await first.bootstrapSeed()
        XCTAssertTrue(seed.conversations.isEmpty)
        XCTAssertEqual(seed.pendingCount, 0)
        XCTAssertEqual(seed.connection.snapshotSeq, 0)

        // Re-opening runs the same migrator again; it must be a no-op rather than a failure.
        let second = try open()
        let actual = try await second.connectionSeed().snapshotSeq
        XCTAssertEqual(actual, 0)
        let actual2 = try await second.conversations().isEmpty
        XCTAssertTrue(actual2)
    }

    func testMigrationImportsEveryAttemptByteExactlyOnce() async throws {
        let legacy = SendAttemptStore(directory: legacyRoot)
        let image = ChatAttachment(url: "/im/v1/uploads/1", content_type: "image/png", file_name: "a.png")
        let plain = Data(#"{"content":"hello","attachments":[]}"#.utf8)
        let withImage = Data(#"{"content":"second","attachments":[{"url":"/im/v1/uploads/1"}]}"#.utf8)
        try legacy.save(SendAttempt(conversationID: "a", sourceMessageID: nil,
                                    draft: PendingSend(key: "k1", content: "hello", attachments: [], requestBody: plain)),
                        origin: origin, userID: "user")
        try legacy.save(SendAttempt(conversationID: "b", sourceMessageID: "s1",
                                    draft: PendingSend(key: "k2", content: "second", attachments: [image], requestBody: withImage)),
                        origin: origin, userID: "user")

        let repo = try open()
        // The import happens before any `/sync`, so `conversations` is still empty here — the
        // migration must not depend on a conversation row (no foreign key on pending_sends).
        let actual = try await repo.conversations().isEmpty
        XCTAssertTrue(actual)
        let attempts = try await repo.pendingAttempts()
        XCTAssertEqual(attempts.count, 2)
        XCTAssertEqual(Set(attempts.map { $0.draft.requestBody! }), [plain, withImage])
        let restored = attempts.first { $0.conversationID == "b" }
        XCTAssertEqual(restored?.sourceMessageID, "s1")
        XCTAssertEqual(restored?.draft.attachments, [image])
        let actual2 = try await repo.migrationReport().allSatisfy { $0.outcome == "imported" }
        XCTAssertTrue(actual2)

        // A second open reads the in-database marker and does not import twice.
        let reopened = try open()
        let actual3 = try await reopened.pendingCount()
        XCTAssertEqual(actual3, 2)
        let actual4 = try await reopened.migrationReport().count
        XCTAssertEqual(actual4, 2)
    }

    func testLegacyEnumerationFailureDoesNotCommitMigrationMarkerAndRetriesExactBytes() async throws {
        let owner = partition.legacyAttemptDirectory(root: legacyRoot)
        try FileManager.default.createDirectory(at: legacyRoot, withIntermediateDirectories: true)
        try Data("fixture: not a directory".utf8).write(to: owner)
        let legacy = SendAttemptStore(directory: legacyRoot)
        XCTAssertThrowsError(try legacy.attemptFiles(origin: origin, userID: partition.userID))
        XCTAssertThrowsError(try legacy.load(origin: origin, userID: partition.userID))
        XCTAssertThrowsError(try open(), "enumeration IO is not a successful empty import")
        let location = ChatStorageLocation.directory(root.appendingPathComponent("db", isDirectory: true))
        let queue = try DatabaseQueue(path: location.databaseURL.path)
        let marker = try await queue.read { db in
            try String.fetchOne(db, sql: "SELECT value FROM cache_meta WHERE key=?", arguments: [ChatRepository.sendAttemptMigrationKey])
        }
        XCTAssertNil(marker)
        try queue.close()
        XCTAssertEqual(owner.deletingLastPathComponent(), legacyRoot)
        try FileManager.default.removeItem(at: owner) // exactly the temporary blocker above
        let body = Data(#"{"content":"frozen exact bytes","attachments":[]}"#.utf8)
        let pending = SendAttempt(conversationID: "a", sourceMessageID: nil,
                                  draft: PendingSend(key: "retry", content: "frozen exact bytes", attachments: [], requestBody: body))
        try legacy.save(pending, origin: origin, userID: partition.userID)
        let file = try XCTUnwrap(legacy.attemptFiles(origin: origin, userID: partition.userID).first)
        let original = try Data(contentsOf: file)
        let reopened = try open()
        let attempts = try await reopened.pendingAttempts()
        XCTAssertEqual(attempts.count, 1)
        XCTAssertEqual(attempts.first?.draft.requestBody, body)
        XCTAssertEqual(try Data(contentsOf: file), original)
        try await reopened.close()
    }

    func testOrphanedPendingConvergesWithFirstSnapshot() async throws {
        let legacy = SendAttemptStore(directory: legacyRoot)
        try legacy.save(SendAttempt(conversationID: "ghost", sourceMessageID: nil,
                                    draft: PendingSend(key: "k", content: "unsent", attachments: [], requestBody: Data("{}".utf8))),
                        origin: origin, userID: "user")
        let repo = try open()
        let actual = try await repo.pendingCount()
        XCTAssertEqual(actual, 1)

        let context = try await repo.writeContext()
        let result = try await repo.applySnapshot([conversation("a")], maxEventID: 3,
                                                 snapshotSeq: context.snapshotSeq + 1, write: context)
        XCTAssertEqual(result.pendingCount, 0)
        XCTAssertEqual(result.revoked, ["ghost"])
        let actual2 = try await repo.revokedConversations()
        XCTAssertEqual(actual2, ["ghost"])
        // No placeholder row: the list only contains what the server confirmed.
        let actual3 = try await repo.conversations().map(\.id)
        XCTAssertEqual(actual3, ["a"])
        let recorded = try await repo.migrationReport()
        XCTAssertTrue(recorded.contains { $0.outcome == "orphaned" })
    }

    func testOrdinaryPartialFirstPageRetainsHistoryBoundaryAcrossReopen() async throws {
        let (repo, context) = try await openConversation("a")
        let newest = try (61...120).map { item(try message($0)) }
        _ = try await repo.applyPage("a", items: newest, hasEarlierMessages: true, write: context)
        // A sparse send/delivery correction is not authority for history completeness.
        _ = try await repo.applyPage("a", items: [item(try message(121))], write: context)
        try await repo.close()
        let reopened = try open()
        let local = try await reopened.timeline("a")
        XCTAssertEqual(local.items.count, 61, "this never reached the 300-row trim threshold")
        XCTAssertTrue(local.olderNeedsNetwork)
        XCTAssertFalse(local.isAtLocalStart)
        XCTAssertEqual(local.nextBefore, "m61")
        let current = try await reopened.writeContext()
        // A metadata refresh must preserve the local completeness fact too.
        _ = try await reopened.applyConversation(conversation("a", title: "Renamed"), members: [], write: current)
        let stillPartial = try await reopened.timeline("a")
        XCTAssertTrue(stillPartial.olderNeedsNetwork)
        let oldest = try (1...60).map { item(try message($0)) }
        _ = try await reopened.applyPage("a", items: oldest, hasEarlierMessages: false, write: current)
        _ = try await reopened.applyPage("a", items: newest, hasEarlierMessages: true, write: current)
        let complete = try await reopened.timeline("a")
        XCTAssertFalse(complete.olderNeedsNetwork, "a latest 60-row page cannot erase the previously reached start")
        XCTAssertTrue(complete.isAtLocalStart)
        try await reopened.close()
    }

    // MARK: - Snapshot and revocation

    func testSnapshotReportsOnlyNewRevocations() async throws {
        let repo = try open()
        var context = try await repo.writeContext()
        _ = try await repo.applySnapshot([conversation("a"), conversation("b")], maxEventID: 1,
                                         snapshotSeq: context.snapshotSeq + 1, write: context)
        context = try await repo.writeContext()
        let second = try await repo.applySnapshot([conversation("a")], maxEventID: 2,
                                                  snapshotSeq: context.snapshotSeq + 1, write: context)
        XCTAssertEqual(second.revoked, ["b"], "a disappearing conversation is reported once")
        context = try await repo.writeContext()
        let third = try await repo.applySnapshot([conversation("a")], maxEventID: 3,
                                                 snapshotSeq: context.snapshotSeq + 1, write: context)
        XCTAssertEqual(third.revoked, [], "an existing tombstone must not be re-reported")
        XCTAssertEqual(third.conversations.map(\.id), ["a"])
    }

    func testStaleWriteContextAndOlderSnapshotAreRejected() async throws {
        let repo = try open()
        let stale = try await repo.writeContext()
        let fresh = try await repo.writeContext()
        _ = try await repo.applySnapshot([conversation("a")], maxEventID: 1,
                                         snapshotSeq: fresh.snapshotSeq + 1, write: fresh)
        do {
            _ = try await repo.applySnapshot([conversation("a")], maxEventID: 2,
                                             snapshotSeq: fresh.snapshotSeq + 1, write: stale)
            XCTFail("a write from the previous snapshot generation must be rejected")
        } catch { XCTAssertEqual(error as? ChatRepositoryError, .staleWrite) }
        do {
            _ = try await repo.applyPage("a", items: [item(try message(1))], write: stale)
            XCTFail("a late page must not be written back after a newer snapshot")
        } catch { XCTAssertEqual(error as? ChatRepositoryError, .staleWrite) }
        do {
            let current = try await repo.writeContext()
            _ = try await repo.applySnapshot([conversation("a")], maxEventID: 3,
                                             snapshotSeq: current.snapshotSeq, write: current)
            XCTFail("an older snapshot sequence must be rejected")
        } catch { XCTAssertEqual(error as? ChatRepositoryError, .staleWrite) }
    }

    func testRevokeDeletesRowsAndTombstoneBlocksLateWrites() async throws {
        let repo = try open()
        let context = try await repo.writeContext()
        _ = try await repo.applyConversation(conversation("a"), members: conversation("a").participants, write: context)
        _ = try await repo.applyPage("a", items: [item(try message(1))], write: context)
        try await repo.setDraft("a", body: "keep me")
        try await repo.upsertPending(SendAttempt(conversationID: "a", sourceMessageID: nil,
                                                 draft: PendingSend(key: "k", content: "x", attachments: [], requestBody: Data("{}".utf8))),
                                     write: context)

        try await repo.revoke("a", reason: .detailForbidden, write: context)
        let actual = try await repo.conversations().isEmpty
        XCTAssertTrue(actual)
        let actual2 = try await repo.timeline("a").items.isEmpty
        XCTAssertTrue(actual2)
        let actual3 = try await repo.draft("a")
        XCTAssertNil(actual3)
        let actual4 = try await repo.pendingCount()
        XCTAssertEqual(actual4, 0)
        let actual5 = try await repo.revokedConversations()
        XCTAssertEqual(actual5, ["a"])

        let revokedContext = try await repo.writeContext()
        do {
            _ = try await repo.applyPage("a", items: [item(try message(2))], write: revokedContext)
            XCTFail("a revoked conversation must refuse a late page")
        } catch { XCTAssertEqual(error as? ChatRepositoryError, .revokedConversation("a")) }
        do {
            try await repo.upsertPending(SendAttempt(conversationID: "a", sourceMessageID: nil,
                                                     draft: PendingSend(key: "k2", content: "y", attachments: [], requestBody: Data("{}".utf8))),
                                         write: revokedContext)
            XCTFail("a revoked conversation must refuse a new pending send")
        } catch { XCTAssertEqual(error as? ChatRepositoryError, .revokedConversation("a")) }

        // The server saying the conversation is accessible again clears the tombstone.
        let next = try await repo.writeContext()
        _ = try await repo.applySnapshot([conversation("a")], maxEventID: 4, snapshotSeq: next.snapshotSeq + 1, write: next)
        let actual6 = try await repo.revokedConversations().isEmpty
        XCTAssertTrue(actual6)
    }

    func testNonWritableConversationDropsOnlyPendingSends() async throws {
        let repo = try open()
        let context = try await repo.writeContext()
        // A migrated record for a conversation the snapshot then reports as read-only: the row
        // stays (the user can still read it), only the unconfirmed send loses its path.
        try await repo.upsertPending(attempt("a", "k1"), write: context)
        _ = try await repo.applySnapshot([conversation("a", canWrite: false)], maxEventID: 1,
                                         snapshotSeq: context.snapshotSeq + 1, write: context)
        let actual = try await repo.pendingCount()
        XCTAssertEqual(actual, 0)
        let actual2 = try await repo.conversations().map(\.id)
        XCTAssertEqual(actual2, ["a"])
        let actual3 = try await repo.revokedConversations().isEmpty
        XCTAssertTrue(actual3, "read-only is not a revocation")

        // The same primitive, called when the store discards attempts for a visible conversation.
        let second = try await repo.writeContext()
        _ = try await repo.applySnapshot([conversation("a", canWrite: false), conversation("b")], maxEventID: 2,
                                         snapshotSeq: second.snapshotSeq + 1, write: second)
        let write = try await repo.writeContext()
        try await repo.upsertPending(attempt("b", "k2"), write: write)
        try await repo.deletePending(conversationID: "b", write: write)
        let actual4 = try await repo.pendingCount()
        XCTAssertEqual(actual4, 0)
        let actual5 = try await repo.conversations().map(\.id).sorted()
        XCTAssertEqual(actual5, ["a", "b"])
    }

    func testDetailRevocationInvalidatesOlderSuccessfulListAndDetailContexts() async throws {
        let repo = try open()
        let old = try await repo.writeContext()
        _ = try await repo.applyConversation(conversation("a"), members: [], write: old)
        try await repo.revoke("a", reason: .detailForbidden, write: old)
        for isList in [true, false] {
            do {
                if isList { _ = try await repo.applyConversationList([conversation("a")], write: old) }
                else { _ = try await repo.applyConversation(conversation("a"), members: [], write: old) }
                XCTFail("an older HTTP 200 cannot undo a newer authoritative denial")
            } catch { XCTAssertEqual(error as? ChatRepositoryError, .staleWrite) }
        }
        let rows = try await repo.conversations()
        let revoked = try await repo.revokedConversations()
        XCTAssertTrue(rows.isEmpty)
        XCTAssertEqual(revoked, ["a"])
    }

    func testPAOperationSurvivesRestartAndRejectsOlderHistory() async throws {
        let (repo, context) = try await openConversation("a")
        var card: [String: Any] = [
            "operation_ref": "team", "action": "team.assemble", "revision": 1, "status": "pending",
            "actions": ["confirm", "cancel"], "title": "组建团队", "summary": "设计师小雨",
            "details": [["label": "职责", "value": "出图"]], "impact": "小雨可读写 /Projects/design",
            "expires_at": "2099-01-01T00:00:00Z"
        ]
        let old = item(try message(2, extra: ["pa_operation": card, "sender_type": "agent"]))
        _ = try await repo.applyPage("a", items: [old], write: context)
        card["revision"] = 2
        card["status"] = "cancelled"
        card["actions"] = [String]()
        let data: [String: Any] = ["conversation_id": "a", "message_id": "m2", "pa_operation": card]
        let event = try JSONDecoder().decode(UserEvent.self, from: JSONSerialization.data(withJSONObject: [
            "op": "event", "event_id": 20, "event_type": "pa.operation.updated", "data": data
        ]))
        _ = try await repo.applyEvent(event, write: context)
        _ = try await repo.applyPage("a", items: [old], write: context)
        let reopened = try open()
        let messages = try await reopened.timeline("a").items
        let current = try XCTUnwrap(messages.first?.message)
        let encoded = try JSONSerialization.jsonObject(with: JSONEncoder().encode(current)) as? [String: Any]
        let stored = try XCTUnwrap(encoded?["pa_operation"] as? [String: Any])
        XCTAssertEqual(stored["revision"] as? Int, 2)
        XCTAssertEqual(stored["status"] as? String, "cancelled")
        XCTAssertEqual(stored["actions"] as? [String], [])
    }

    func testDiscardDeletesMessageAndBoundaryAndBlocksOlderPageAfterReopen() async throws {
        let (repo, context) = try await openConversation("a")
        let boundary = TimelineItem(type: "boundary", boundaryID: "b2", conversation_id: "a",
                                    agent_id: "agent", before_message_id: "m2", applied_at: "now")
        let page = [item(try message(1)), item(try message(2)), boundary]
        _ = try await repo.applyPage("a", items: page, write: context)
        let event = try JSONDecoder().decode(UserEvent.self, from: Data("""
            {"op":"event","event_id":20,"event_type":"message.discarded","data":{"conversation_id":"a","message_id":"m2"}}
            """.utf8))
        _ = try await repo.applyEvent(event, write: context)
        let cursor = try await repo.connectionSeed().maxEventID
        XCTAssertEqual(cursor, 20)
        let reopened = try open()
        let current = try await reopened.writeContext()
        _ = try await reopened.applyPage("a", items: page, write: current)
        let ids = try await reopened.timeline("a").items.map(\.id)
        XCTAssertEqual(ids, ["m1"], "a cached old page must not resurrect discarded content or its boundary")
    }

    func testSchemaFailureDoesNotQuarantineAValidDatabase() throws {
        let location = ChatStorageLocation.directory(root.appendingPathComponent("schema-error"))
        try location.prepare()
        let queue = try DatabaseQueue(path: location.databaseURL.path)
        try queue.write { db in
            try db.execute(sql: "CREATE TABLE cache_meta(unexpected TEXT)")
            try db.execute(sql: "INSERT INTO cache_meta(unexpected) VALUES('recoverable')")
        }
        try queue.close()
        XCTAssertThrowsError(try open(location))
        let preserved = try DatabaseQueue(path: location.databaseURL.path)
        let value = try preserved.read { db in try String.fetchOne(db, sql: "SELECT unexpected FROM cache_meta") }
        XCTAssertEqual(value, "recoverable")
        try preserved.close()
        let files = try FileManager.default.contentsOfDirectory(atPath: location.directoryURL.path)
        XCTAssertFalse(files.contains { $0.contains("corrupt") }, "schema/IO failures are not evidence of corruption")
    }

    func testCorruptDatabaseIsQuarantinedAndRebuilt() async throws {
        let location = ChatStorageLocation.directory(root.appendingPathComponent("corrupt"))
        try location.prepare()
        let original = Data("not a SQLite database".utf8)
        try original.write(to: location.databaseURL)
        let repo = try open(location)
        let seed = try await repo.bootstrapSeed()
        XCTAssertTrue(seed.conversations.isEmpty)
        let files = try FileManager.default.contentsOfDirectory(at: location.directoryURL, includingPropertiesForKeys: nil)
        let quarantine = try XCTUnwrap(files.first { $0.lastPathComponent.contains("corrupt-") })
        XCTAssertEqual(try Data(contentsOf: quarantine), original)
    }

    // MARK: - Timeline

    func testTrimKeepsWindowAndDropsAnchoredBoundary() async throws {
        let (repo, context) = try await openConversation("a")
        let first = try (1...300).map { item(try message($0)) }
        let boundary = TimelineItem(type: "boundary", boundaryID: "b-old", conversation_id: "a",
                                    agent_id: "agent", before_message_id: "m10", applied_at: "2026-11-01T00:00:00Z")
        _ = try await repo.applyPage("a", items: first + [boundary], write: context)
        let actual = try await repo.timeline("a").items.count
        XCTAssertEqual(actual, 301)

        let second = try (301...350).map { item(try message($0)) }
        let page = try await repo.applyPage("a", items: second, write: context)
        XCTAssertEqual(page.items.compactMap { $0.message?.id }.count, ChatRepository.retentionLimit)
        XCTAssertEqual(page.items.first?.message?.id, "m51")
        XCTAssertTrue(page.olderNeedsNetwork)
        XCTAssertFalse(page.isAtLocalStart)
        XCTAssertEqual(page.nextBefore, "m51", "the cursor points at the oldest retained row")
        XCTAssertFalse(page.items.contains { $0.boundaryID == "b-old" }, "a boundary whose anchor was trimmed is gone")
    }

    func testTimelineOrderingMatchesTimelineMerge() async throws {
        let (repo, context) = try await openConversation("a")
        let sameSecond = "2026-11-01T00:00:00Z"
        let items = [item(try message(2, createdAt: sameSecond)), item(try message(1, createdAt: sameSecond)),
                     item(try message(3, createdAt: "2026-11-01T00:00:01Z"))]
        _ = try await repo.applyPage("a", items: items, write: context)
        let stored = try await repo.timeline("a").items.map(\.id)
        let merged = TimelineMerge.merge(current: [], page: items, older: false, discarded: []).map(\.id)
        XCTAssertEqual(stored, merged)
        XCTAssertEqual(stored, ["m1", "m2", "m3"])
    }

    func testPayloadAndBoundaryRoundTrip() async throws {
        let repo = try open()
        let context = try await repo.writeContext()
        _ = try await repo.applyConversation(conversation("a"), members: conversation("a").participants, write: context)
        let rich = try message(1, extra: ["interactive": ["format": "openui", "catalog_version": "1",
                                                          "source": "agent", "read_only": true,
                                                          "superseded_by": "m9"],
                                        "tool_calls": [["id": "t1", "name": "search", "status": "completed",
                                                        "output": "ok", "duration_ms": 12.5]]])
        let boundary = TimelineItem(type: "boundary", boundaryID: "b1", conversation_id: "a",
                                    agent_id: "agent", before_message_id: "m1", applied_at: "2026-11-01T00:00:00Z")
        _ = try await repo.applyPage("a", items: [boundary, item(rich)], write: context)

        let page = try await repo.timeline("a")
        XCTAssertEqual(page.items.compactMap(\.boundaryID), ["b1"])
        XCTAssertEqual(page.items.first?.boundaryID, "b1", "the boundary stays attached above its message")
        let restored = try XCTUnwrap(page.items.last?.message)
        XCTAssertEqual(restored.interactive?.format, "openui")
        XCTAssertEqual(restored.interactive?.read_only, true)
        XCTAssertEqual(restored.interactive?.superseded_by, "m9")
        XCTAssertEqual(restored.tool_calls?.first?.duration_ms, 12.5)
    }

    func testDraftFlushKeepsLatestSnapshot() async throws {
        let (repo, _) = try await openConversation("a")
        try await repo.setDraft("a", body: "first")
        try await repo.setDraft("a", body: "second")
        let actual = try await repo.draft("a")
        XCTAssertEqual(actual, "second")
        try await repo.setDraft("a", body: "")
        let actual2 = try await repo.draft("a")
        XCTAssertNil(actual2)
    }

    func testPendingTransactionOnlyConsumesItsMatchingOrdinaryComposerDraft() async throws {
        let (repo, context) = try await openConversation("a")
        let ordinary = SendAttempt(conversationID: "a", sourceMessageID: nil,
                                   draft: PendingSend(key: "frozen", content: "sent text", attachments: [], requestBody: Data("{}".utf8)))
        try await repo.setDraft("a", body: "later edit")
        try await repo.upsertPending(ordinary, write: context)
        let later = try await repo.draft("a")
        XCTAssertEqual(later, "later edit", "the pending request cannot consume a newer composer draft")
        let interaction = SendAttempt(conversationID: "a", sourceMessageID: "card", draft: ordinary.draft)
        try await repo.setDraft("a", body: ordinary.draft.content)
        try await repo.upsertPending(interaction, write: context)
        let independent = try await repo.draft("a")
        XCTAssertEqual(independent, ordinary.draft.content, "a card reply does not consume ordinary composer text")
        // feat-874 decouples pending_sends from drafts: enqueueSend clears the composer synchronously,
        // so persisting/retrying a pending send must never delete a newly typed identical draft.
        try await repo.upsertPending(ordinary, write: context)
        let preserved = try await repo.draft("a")
        XCTAssertEqual(preserved, ordinary.draft.content)
        try await repo.close()
    }

    func testReadBoundaryDoesNotChangeConversationProjection() async throws {
        let repo = try open()
        let context = try await repo.writeContext()
        _ = try await repo.applySnapshot([conversation("a", unread: 3)], maxEventID: 1,
                                         snapshotSeq: context.snapshotSeq + 1, write: context)
        try await repo.markReadBoundary("a", messageID: "m1")
        // U1 records the confirmed boundary but never derives unread from it (U3 owns that).
        let actual = try await repo.conversations().first?.unread_count
        XCTAssertEqual(actual, 3)
    }

    // MARK: - Partition lifecycle

    func testPurgeLeavesNothingToRead() async throws {
        let store = ChatStorageLocation.directory(root.appendingPathComponent("db", isDirectory: true))
        let repo = try open(store)
        let context = try await repo.writeContext()
        _ = try await repo.applySnapshot([conversation("a")], maxEventID: 1,
                                         snapshotSeq: context.snapshotSeq + 1, write: context)
        try await repo.setDraft("a", body: "draft")
        try await repo.purge()
        XCTAssertFalse(FileManager.default.fileExists(atPath: store.databaseURL.path))
        let reopened = try open(store)
        let actual = try await reopened.conversations().isEmpty
        XCTAssertTrue(actual)
        let actual2 = try await reopened.connectionSeed().snapshotSeq
        XCTAssertGreaterThan(actual2, 0, "the surviving purge intent is applied before a new cache can be read")
        let actual3 = try await reopened.draft("a")
        XCTAssertNil(actual3)
    }

    func testPolicyCommittedBeforeSQLRollbackIsAppliedBeforeTheNextRead() async throws {
        let (repo, context) = try await openConversation("a")
        let fixture = try DatabaseQueue(path: repo.location.databaseURL.path)
        try await fixture.write { db in
            try db.execute(sql: "CREATE TRIGGER fail_cleanup BEFORE DELETE ON conversations BEGIN SELECT RAISE(ABORT, 'isolated cleanup failure'); END")
        }
        do {
            try await repo.revoke("a", reason: .detailForbidden, write: context)
            XCTFail("the isolated SQL trigger must abort the cleanup transaction")
        } catch {
            XCTAssertNotNil(try repo.attemptPersistence.policy().conversationCleanups["a"])
        }
        try await fixture.write { db in try db.execute(sql: "DROP TRIGGER fail_cleanup") }
        try fixture.close()
        let afterRetry = try await repo.conversations()
        let tombstones = try await repo.revokedConversations()
        XCTAssertTrue(afterRetry.isEmpty, "even the same repository must replay the committed policy before reading old rows")
        XCTAssertEqual(tombstones, ["a"])
    }

    func testNewHandoffAfterReauthorizationSurvivesReplayedOldTombstone() async throws {
        let repo = try open()
        _ = try repo.attemptPersistence.recordCleanup("a", kind: .revokeAccess)
        let newAttempt = attempt("a", "new-after-network-regrant")
        try repo.attemptPersistence.save(newAttempt, stamp: repo.attemptPersistence.stamp(for: "a"))
        try await repo.close()
        let reopened = try open()
        let keys = try await reopened.pendingAttempts().map { $0.draft.key }
        let conversations = try await reopened.conversations()
        XCTAssertEqual(keys, [newAttempt.draft.key], "an old replayed tombstone is not a newer denial of the current-stamp request")
        XCTAssertTrue(conversations.isEmpty, "the orphan pending is not a fabricated conversation")
    }

    func testRepeatedReadonlyCleanupRotatesForAnUnhandedOffNewRequestEvenIfSQLFails() async throws {
        let repo = try open()
        var context = try await repo.writeContext()
        _ = try await repo.applyConversation(conversation("a", canWrite: false), members: [], write: context)
        let oldGeneration = try XCTUnwrap(repo.attemptPersistence.policy().conversationCleanups["a"]?.generation)
        context = try await repo.writeContext()
        _ = try await repo.applyConversation(conversation("a", canWrite: true), members: [], write: context)
        let pending = attempt("a", "new-between-readonly-events")
        try repo.attemptPersistence.save(pending, stamp: repo.attemptPersistence.stamp(for: "a"))
        let file = try XCTUnwrap(repo.attemptPersistence.loadHandoffs().first?.fileURL)
        let fixture = try DatabaseQueue(path: repo.location.databaseURL.path)
        try await fixture.write { db in
            try db.execute(sql: "CREATE TRIGGER fail_receipt BEFORE INSERT ON cache_meta WHEN NEW.key='policy.conversation.a' BEGIN SELECT RAISE(ABORT, 'isolated receipt failure'); END")
        }
        do {
            _ = try await repo.applyConversation(conversation("a", canWrite: false), members: [], write: context)
            XCTFail("the isolated receipt failure must abort the SQL transaction")
        } catch {
            XCTAssertNotEqual(try repo.attemptPersistence.policy().conversationCleanups["a"]?.generation, oldGeneration)
            XCTAssertTrue(FileManager.default.fileExists(atPath: file.path), "the crash fixture retains the old handoff bytes")
        }
        try await fixture.write { db in try db.execute(sql: "DROP TRIGGER fail_receipt") }
        try fixture.close()
        try await repo.close()
        let reopened = try open()
        let remaining = try await reopened.pendingAttempts()
        XCTAssertTrue(remaining.isEmpty, "the pre-cleanup file must be ineligible despite the older SQL receipt/state")
    }

    func testKnownDetailRevocationRotatesForANewHandoffEvenWhenItsReceiptFails() async throws {
        try await assertKnownRevocationRotates(snapshot: false)
    }

    func testKnownSnapshotRevocationRotatesForANewHandoffEvenWhenItsReceiptFails() async throws {
        try await assertKnownRevocationRotates(snapshot: true)
    }

    private func assertKnownRevocationRotates(snapshot: Bool) async throws {
            let location = ChatStorageLocation.directory(root.appendingPathComponent(snapshot ? "snapshot" : "detail"))
            let repo = try open(location)
            var context = try await repo.writeContext()
            _ = try await repo.applyConversation(conversation("a"), members: [], write: context)
            try await repo.revoke("a", reason: .detailForbidden, write: context)
            let oldGeneration = try XCTUnwrap(repo.attemptPersistence.policy().conversationCleanups["a"]?.generation)
            // A degraded network regrant can create a new handoff while the unavailable SQL
            // cache still has its older tombstone. A later denial must qualify this request too.
            let pending = attempt("a", "new-between-denials")
            try repo.attemptPersistence.save(pending, stamp: repo.attemptPersistence.stamp(for: "a"))
            let file = try XCTUnwrap(repo.attemptPersistence.loadHandoffs().first?.fileURL)
            context = try await repo.writeContext()
            let fixture = try DatabaseQueue(path: repo.location.databaseURL.path)
            try await fixture.write { db in
                try db.execute(sql: "CREATE TRIGGER fail_receipt BEFORE INSERT ON cache_meta WHEN NEW.key='policy.conversation.a' BEGIN SELECT RAISE(ABORT, 'isolated repeated denial failure'); END")
            }
            do {
                if snapshot {
                    _ = try await repo.applySnapshot([], maxEventID: 20, snapshotSeq: context.snapshotSeq + 1, write: context)
                } else {
                    try await repo.revoke("a", reason: .detailForbidden, write: context)
                }
                XCTFail("the isolated receipt failure must abort the SQL transaction")
            } catch {
                XCTAssertNotEqual(try repo.attemptPersistence.policy().conversationCleanups["a"]?.generation, oldGeneration)
                XCTAssertTrue(FileManager.default.fileExists(atPath: file.path), "the crash fixture retains the pre-denial file")
            }
            try await fixture.write { db in try db.execute(sql: "DROP TRIGGER fail_receipt") }
            try fixture.close()
            try await repo.close()
            let reopened = try open(location)
            let remaining = try await reopened.pendingAttempts()
            XCTAssertTrue(remaining.isEmpty, "neither a known tombstone nor an old receipt may qualify the newly denied request")
            try await reopened.close()
    }

    func testSnapshotAbsenceIncludesAnUnimportedHandoffWithoutASQLRow() async throws {
        let repo = try open()
        let pending = attempt("a", "not-yet-handed-off")
        try repo.attemptPersistence.save(pending, stamp: repo.attemptPersistence.stamp(for: "a"))
        let context = try await repo.writeContext()
        _ = try await repo.applySnapshot([], maxEventID: 20, snapshotSeq: context.snapshotSeq + 1, write: context)
        let handoffs = try repo.attemptPersistence.loadHandoffs()
        let remaining = try await repo.pendingAttempts()
        XCTAssertTrue(handoffs.isEmpty, "an authoritative absence also qualifies the separate fallback namespace")
        XCTAssertTrue(remaining.isEmpty, "a late import cannot restore a request already excluded by the snapshot")
    }

    func testPurgeStillRemovesFilesWhenItsConnectionIsAlreadyClosed() async throws {
        let repo = try open()
        let directory = repo.location.directoryURL
        try await repo.close()
        // Deterministic residual-file fixture: this is also the state after a previous purge
        // closed SQLite but filesystem removal failed. Closed must not bypass that tail.
        XCTAssertTrue(FileManager.default.fileExists(atPath: directory.path))
        try await repo.purge()
        XCTAssertFalse(FileManager.default.fileExists(atPath: directory.path))
        XCTAssertNotNil(try repo.attemptPersistence.policy().purgeGeneration)
    }

    func testPurgeThenReopenCannotReimportLegacyButAcceptsANewRequest() async throws {
        let legacy = SendAttemptStore(directory: legacyRoot)
        try legacy.save(attempt("a", "legacy"), origin: origin, userID: partition.userID)
        let files = try legacy.attemptFiles(origin: origin, userID: partition.userID)
        let original = try files.map { try Data(contentsOf: $0) }
        let repo = try open()
        let beforePurge = try await repo.pendingCount()
        XCTAssertEqual(beforePurge, 1)
        try await repo.purge()
        let reopened = try open()
        let afterPurge = try await reopened.pendingCount()
        XCTAssertEqual(afterPurge, 0)
        XCTAssertEqual(try files.map { try Data(contentsOf: $0) }, original, "legacy bytes remain read-only")
        let context = try await reopened.writeContext()
        _ = try await reopened.applyConversation(conversation("a"), members: [], write: context)
        try await reopened.upsertPending(attempt("a", "new"), write: context)
        let newKeys = try await reopened.pendingAttempts().map { $0.draft.key }
        XCTAssertEqual(newKeys, ["new"])
    }

    func testCommittedDiscardIntentBeforeDBCleanupPreservesReadableHistoryAndDraft() async throws {
        let legacy = SendAttemptStore(directory: legacyRoot)
        try legacy.save(attempt("a", "legacy"), origin: origin, userID: partition.userID)
        let (repo, context) = try await openConversation("a")
        _ = try await repo.applyPage("a", items: [item(try message(1))], write: context)
        try await repo.setDraft("a", body: "still editable local text")
        try await repo.close()
        // Isolated crash fixture: the external intent committed, the SQL transaction never ran.
        _ = try repo.attemptPersistence.recordCleanup("a", kind: .discardPending)
        let reopened = try open()
        let count = try await reopened.pendingCount()
        let conversations = try await reopened.conversations().map(\.id)
        let timeline = try await reopened.timeline("a").items.map(\.id)
        let draft = try await reopened.draft("a")
        let revoked = try await reopened.revokedConversations()
        XCTAssertEqual(count, 0)
        XCTAssertEqual(conversations, ["a"])
        XCTAssertEqual(timeline, ["m1"])
        XCTAssertEqual(draft, "still editable local text")
        XCTAssertTrue(revoked.isEmpty)
        XCTAssertEqual(try legacy.load(origin: origin, userID: partition.userID).count, 1)
    }

    func testCommittedAccessRevocationBeforeDBCleanupRemovesAllReadableContent() async throws {
        let (repo, context) = try await openConversation("a")
        _ = try await repo.applyPage("a", items: [item(try message(1))], write: context)
        try await repo.setDraft("a", body: "private")
        try await repo.upsertPending(attempt("a", "pending"), write: context)
        try await repo.close()
        _ = try repo.attemptPersistence.recordCleanup("a", kind: .revokeAccess)
        let reopened = try open()
        let conversations = try await reopened.conversations()
        let timeline = try await reopened.timeline("a").items
        let draft = try await reopened.draft("a")
        let count = try await reopened.pendingCount()
        let revoked = try await reopened.revokedConversations()
        XCTAssertTrue(conversations.isEmpty)
        XCTAssertTrue(timeline.isEmpty)
        XCTAssertNil(draft)
        XCTAssertEqual(count, 0)
        XCTAssertEqual(revoked, ["a"])
    }

    func testRevocationSurvivesCorruptionWithoutExcludingAnotherConversationLegacy() async throws {
        let legacy = SendAttemptStore(directory: legacyRoot)
        for id in ["a", "b"] { try legacy.save(attempt(id, "old-\(id)"), origin: origin, userID: partition.userID) }
        let repo = try open()
        let context = try await repo.writeContext()
        try await repo.revoke("a", reason: .detailForbidden, write: context)
        let location = repo.location
        try await repo.close()
        try Data("actual corrupt sqlite fixture".utf8).write(to: location.databaseURL)
        let rebuilt = try open()
        let restoredIDs = try await rebuilt.pendingAttempts().map(\.conversationID)
        XCTAssertEqual(restoredIDs, ["b"])
        XCTAssertEqual(try legacy.load(origin: origin, userID: partition.userID).count, 2)
        let newContext = try await rebuilt.writeContext()
        _ = try await rebuilt.applyConversation(conversation("a"), members: [], write: newContext)
        try await rebuilt.upsertPending(attempt("a", "new-after-regrant"), write: newContext)
        let restoredKeys = try await rebuilt.pendingAttempts().map { $0.draft.key }
        XCTAssertEqual(Set(restoredKeys), ["old-b", "new-after-regrant"])
    }

    func testPurgeWithCommittedReceiptAndResidualHandoffDoesNotResurrectIt() async throws {
        let repo = try open()
        let persistence = repo.attemptPersistence
        let old = attempt("a", "old-handoff")
        try persistence.save(old, stamp: persistence.stamp(for: "a"))
        let handoff = try XCTUnwrap(persistence.loadHandoffs().first)
        let bytes = try Data(contentsOf: handoff.fileURL)
        try await repo.purge()
        // Restore only the obsolete file, modelling a crash/file-deletion failure after the
        // policy and SQL receipt committed. The external policy remains the current one.
        try repo.location.prepare()
        try bytes.write(to: handoff.fileURL)
        let reopened = try open()
        let oldAttempts = try await reopened.pendingAttempts()
        XCTAssertTrue(oldAttempts.isEmpty)
        let fresh = attempt("a", "new-handoff")
        try persistence.save(fresh, stamp: persistence.stamp(for: "a"))
        let freshKeys = try await reopened.pendingAttempts().map { $0.draft.key }
        XCTAssertEqual(freshKeys, ["new-handoff"])
    }

    func testHandoffAfterOpenIsImportedOnceAndItsCommitMarkerSurvivesResolution() async throws {
        let repo = try open()
        let pending = attempt("a", "late-handoff")
        let persistence = repo.attemptPersistence
        try persistence.save(pending, stamp: persistence.stamp(for: "a"))
        let file = try XCTUnwrap(persistence.loadHandoffs().first?.fileURL)
        let bytes = try Data(contentsOf: file)
        let restoredBody = try await repo.pendingAttempts().first?.draft.requestBody
        XCTAssertEqual(restoredBody, pending.draft.requestBody)
        let context = try await repo.writeContext()
        try await repo.removePending(pending, write: context)
        try bytes.write(to: file)
        let remaining = try await repo.pendingAttempts()
        XCTAssertTrue(remaining.isEmpty, "a leftover handed-off file cannot recreate a resolved DB row")
    }

    func testSchemaV9PersistsAndUpdatesActorAvatarVersionAcrossRestart() async throws {
        let repo = try open()
        let context = try await repo.writeContext()
        var chat = conversation("avatar-chat")
        chat.participants = [
            ActorRef(type: "user", id: "u1", display_name: "Alice", user_id: "u1", avatar_version: "a1b2c3d4e5f6"),
            ActorRef(type: "user", id: "u2", display_name: "Bob", user_id: "u2", avatar_version: nil),
        ]
        _ = try await repo.applySnapshot([chat], maxEventID: 1, snapshotSeq: context.snapshotSeq + 1, write: context)
        try await repo.close()

        let location = ChatStorageLocation.directory(root.appendingPathComponent("db", isDirectory: true))
        let rawQueue = try DatabaseQueue(path: location.databaseURL.path)
        let schemaVer = try await rawQueue.read { db in
            try String.fetchOne(db, sql: "SELECT value FROM cache_meta WHERE key='schema.version'")
        }
        XCTAssertEqual(schemaVer, "14")
        try rawQueue.close()

        let reopened = try open(location)
        let loaded = try await reopened.conversations()
        XCTAssertEqual(loaded.first?.participants.first(where: { $0.id == "u1" })?.avatar_version, "a1b2c3d4e5f6")
        XCTAssertNil(loaded.first?.participants.first(where: { $0.id == "u2" })?.avatar_version)

        // Real-time updateActorProfile updates display_name & avatar_version in place, and clears on nil.
        let updated = try await reopened.updateActorProfile(userID: "u1", displayName: "Alice Lin", avatarVersion: "ff0011223344", hasAvatarVersion: true)
        XCTAssertEqual(updated.first?.participants.first(where: { $0.id == "u1" })?.display_name, "Alice Lin")
        XCTAssertEqual(updated.first?.participants.first(where: { $0.id == "u1" })?.avatar_version, "ff0011223344")

        let cleared = try await reopened.updateActorProfile(userID: "u1", displayName: nil, avatarVersion: nil, hasAvatarVersion: true)
        XCTAssertNil(cleared.first?.participants.first(where: { $0.id == "u1" })?.avatar_version)
        try await reopened.close()
    }

    func testThreadStructuredCacheBoundsSanitizesAndPreservesDisplayStructureAcrossRestart() async throws {
        let (repo, context) = try await openConversation("a")
        let rootMessage = try message(0, extra: [
            "content": "根消息 **加粗**",
            "thread": ["reply_count": 20, "latest_preview": "should-not-linger-after-discard"]
        ])
        _ = try await repo.applyPage("a", items: [item(rootMessage)], write: context)
        var replies = try (1...20).map { try message($0, extra: ["thread_root_message_id": "m0"]) }
        replies[17] = try message(18, extra: [
            "thread_root_message_id": "m0", "sender_type": "agent", "delivery_status": "running",
            "content": "in-flight-agent-reply-must-not-cache"
        ])
        replies[18] = try message(19, extra: [
            "thread_root_message_id": "m0", "sender_type": "agent",
            "content": "保留 **Markdown** 与 `nano-node-management` ![](data:image/png;base64,AAAA)",
            "reply_to": [
                "message_id": "m17",
                "sender": ["type": "user", "id": "user", "display_name": "J"],
                "content": "被引用的原话",
                "attachments": []
            ],
            "attachments": [
                ["url": "/im/v1/conversations/a/attachments/spec-md", "file_name": "feat-995-spec.md", "content_type": "text/markdown"],
                ["url": "data:text/plain;base64,SEk=", "file_name": "inline-data-must-drop.txt", "content_type": "text/plain"]
            ],
            "task_cards": [["graph_id": "tg_995", "node_id": "n1"]],
            "tool_calls": [["id": "t", "name": "desk", "status": "done", "output": "private-tool"]],
            "thinking": [["seq": 1, "text": "private-thinking"]],
            "interactive": ["format": "openui", "catalog_version": "nano-iui-1", "source": "root = Card([Title(\"PA 怎么管理设置\", \"md\")])"]
        ])
        replies[19] = try message(20, extra: [
            "thread_root_message_id": "m0", "content": "",
            "attachments": [["url": "/im/v1/conversations/a/attachments/design-md", "file_name": "feat-995-design.md", "content_type": "text/markdown"]]
        ])
        try await repo.saveThreadWindow("a", rootID: "m0", root: rootMessage, replies: replies, replyCount: 20, cleanupRevision: 0, write: context)
        try await repo.close()

        let location = ChatStorageLocation.directory(root.appendingPathComponent("db", isDirectory: true))
        let rawQueue = try DatabaseQueue(path: location.databaseURL.path)
        let rawPayloads = try await rawQueue.read { db in
            try String.fetchAll(db, sql: "SELECT payload_json FROM thread_reply_cache WHERE conversation_id='a' AND root_id='m0'")
        }
        let rawRootJSON = try await rawQueue.read { db in
            try String.fetchOne(db, sql: "SELECT root_payload_json FROM thread_window_cache WHERE conversation_id='a' AND root_id='m0'")
        }
        try rawQueue.close()
        let combined = rawPayloads.joined(separator: "\n") + "\n" + (rawRootJSON ?? "")
        XCTAssertFalse(combined.contains("private-tool"))
        XCTAssertFalse(combined.contains("private-thinking"))
        XCTAssertFalse(combined.contains("root = Card("))
        XCTAssertFalse(combined.contains("base64,AAAA"))
        XCTAssertFalse(combined.contains("inline-data-must-drop.txt"))
        XCTAssertFalse(combined.contains("should-not-linger-after-discard"))

        let reopened = try open(location)
        let loadedWindow = try await reopened.cachedThreadWindow("a", rootID: "m0")
        let window = try XCTUnwrap(loadedWindow)
        // Replies suffix(15) is m6..m20, minus m18 (running agent reply).
        XCTAssertEqual(window.replies.map(\.id), (6...20).filter { $0 != 18 }.map { "m\($0)" })
        XCTAssertEqual(window.replyCount, 20)
        XCTAssertEqual(window.root?.id, "m0")
        XCTAssertNil(window.root?.toDisplayMessage().thread)

        let rich = try XCTUnwrap(window.replies.first { $0.id == "m19" })
        XCTAssertEqual(rich.sender_type, "agent")
        XCTAssertTrue(rich.content.contains("**Markdown**"))
        XCTAssertTrue(rich.content.contains("`nano-node-management`"))
        XCTAssertFalse(rich.content.contains("data:image"))
        XCTAssertEqual(rich.reply_to?.message_id, "m17")
        XCTAssertEqual(rich.attachments.map(\.file_name), ["feat-995-spec.md"])
        XCTAssertEqual(rich.task_cards, [TaskCardRef(graph_id: "tg_995", node_id: "n1")])
        XCTAssertEqual(rich.interactive_summary?.catalog_version, "nano-iui-1")
        XCTAssertEqual(rich.interactive_summary?.title, "PA 怎么管理设置")
        let displayRich = rich.toDisplayMessage()
        XCTAssertNil(displayRich.interactive)
        XCTAssertNil(displayRich.tool_calls)
        XCTAssertNil(displayRich.thinking)

        let main = try await reopened.timeline("a")
        XCTAssertEqual(main.items.map(\.id), ["m0"])
        XCTAssertEqual(main.items.first?.message?.thread?.reply_count, 20)

        // Direct sanitization edge-cases: >64KB truncation, data: title rejection, 120-char title cap,
        // and filtering of failed/system_notice replies.
        let huge = String(repeating: "A", count: 70_000)
        var hugeMsg = try message(30, extra: ["thread_root_message_id": "m0", "content": huge])
        hugeMsg.interactive = MessageInteractive(format: "openui", catalog_version: "nano-iui-1", source: #"Title("data:image/png;base64,AAAA")"#)
        let sanitizedHuge = try XCTUnwrap(CachedThreadMessage(reply: hugeMsg))
        XCTAssertLessThanOrEqual(sanitizedHuge.content.utf8.count, 64 * 1024 + 4)
        XCTAssertNil(sanitizedHuge.interactive_summary?.title, "data: URI titles must be rejected")

        let longTitle = String(repeating: "标题", count: 80)
        XCTAssertNil(CachedInteractiveCardSummary.extractTitle(from: #"Title("\#(longTitle)")"#),
                     "Titles exceeding 120 characters must not match")
        XCTAssertEqual(CachedInteractiveCardSummary.extractTitle(from: #"CardHeader("设置总览")"#), "设置总览")

        let failedReply = try message(31, extra: ["thread_root_message_id": "m0", "delivery_status": "failed"])
        XCTAssertNil(CachedThreadMessage(reply: failedReply))
        let noticeReply = try message(32, extra: [
            "thread_root_message_id": "m0",
            "system_notice": ["kind": "info", "text": "notice"]
        ])
        XCTAssertNil(CachedThreadMessage(reply: noticeReply))
    }

    func testMigrationV12ToV13DropsLegacyThreadTextTableWithoutTouchingOtherTables() async throws {
        let location = ChatStorageLocation.directory(root.appendingPathComponent("db-v13-mig", isDirectory: true))
        let repo = try open(location)
        let context = try await repo.writeContext()
        _ = try await repo.applyConversation(conversation("a"), members: [], write: context)
        _ = try await repo.applyPage("a", items: [item(try message(1))], write: context)
        try await repo.setDraft("a", body: "keep my draft")
        try await repo.close()

        // Simulate a v12 database that still had legacy thread_reply_text and had not run v13 yet.
        let rawQueue = try DatabaseQueue(path: location.databaseURL.path)
        try await rawQueue.write { db in
            try db.execute(sql: "DROP TABLE IF EXISTS thread_reply_cache")
            try db.execute(sql: "DROP TABLE IF EXISTS thread_window_cache")
            try db.execute(sql: "DELETE FROM grdb_migrations WHERE identifier='v13_thread_reply_cache'")
            try db.execute(sql: """
                CREATE TABLE thread_reply_text(
                    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
                    root_id TEXT NOT NULL, message_id TEXT NOT NULL,
                    sender_name TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL,
                    PRIMARY KEY(conversation_id, root_id, message_id));
                INSERT INTO thread_reply_text VALUES('a','m1','m2','J','legacy plain text','2026-12-01T00:00:00Z');
                UPDATE cache_meta SET value='12' WHERE key='schema.version';
                """)
        }
        try rawQueue.close()

        let upgraded = try open(location)
        let legacyTableExists = try await DatabaseQueue(path: location.databaseURL.path).read { db in
            try Bool.fetchOne(db, sql: "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='thread_reply_text')") ?? false
        }
        XCTAssertFalse(legacyTableExists)
        let threadCache = try await upgraded.cachedThreadWindow("a", rootID: "m1")
        XCTAssertNil(threadCache)
        // Unrelated main messages and drafts remain completely intact.
        let timeline = try await upgraded.timeline("a")
        XCTAssertEqual(timeline.items.map(\.id), ["m1"])
        let draft = try await upgraded.draft("a")
        XCTAssertEqual(draft, "keep my draft")
        try await upgraded.close()
    }

    func testDiscardAndCleanupFencePreviouslyVisitedThreads() async throws {
        let (repo, original) = try await openConversation("a")
        let rootMessage = try message(0, extra: ["id": "root"])
        let replies = try (1...2).map { try message($0, extra: ["thread_root_message_id": "root"]) }
        func save(_ context: ChatWriteContext, revision: Int = 0) async throws {
            try await repo.saveThreadWindow("a", rootID: "root", root: rootMessage, replies: replies, cleanupRevision: revision, write: context)
        }
        func discard(_ id: String, eventID: Int, context: ChatWriteContext) async throws {
            let event = try JSONDecoder().decode(UserEvent.self, from: Data("""
                {"op":"event","event_id":\(eventID),"event_type":"message.discarded","data":{"conversation_id":"a","message_id":"\(id)"}}
                """.utf8))
            _ = try await repo.applyEvent(event, write: context)
        }
        try await save(original)
        try await discard("m2", eventID: 1, context: original)
        do { try await save(original); XCTFail("discard must fence old requests") } catch ChatRepositoryError.staleWrite {}
        let current = try await repo.writeContext()
        try await save(current)
        let surviving = try await repo.cachedThreadWindow("a", rootID: "root")
        XCTAssertEqual(surviving?.replies.map(\.id), ["m1"])
        _ = try await repo.applyPage("a", items: [], executionCleanupRevision: 1, write: current)
        do { try await save(current); XCTFail("cleanup must fence old requests") } catch ChatRepositoryError.staleWrite {}
        let cleaned = try await repo.cachedThreadWindow("a", rootID: "root")
        XCTAssertNil(cleaned)
        try await save(current, revision: 1)
        try await discard("root", eventID: 2, context: current)
        try await save(try await repo.writeContext(), revision: 1)
        let removed = try await repo.cachedThreadWindow("a", rootID: "root")
        XCTAssertNil(removed)
    }

    func testVisitorRevokeAndGlobalRetentionOfVisitedThreads() async throws {
        let (repo, context) = try await openConversation("a")
        func save(_ n: Int) async throws {
            let id = "root-\(n)"
            let reply = try message(n, extra: ["thread_root_message_id": id])
            try await repo.saveThreadWindow("a", rootID: id, root: nil, replies: [reply], cleanupRevision: 0, write: context)
        }
        for i in 0...64 { try await save(i) }
        let oldest = try await repo.cachedThreadWindow("a", rootID: "root-0")
        let latest = try await repo.cachedThreadWindow("a", rootID: "root-64")
        XCTAssertNil(oldest)
        XCTAssertEqual(latest?.replies.first?.id, "m64")

        // Verify composite FK cascaded child reply rows for evicted window root-0.
        let location = ChatStorageLocation.directory(root.appendingPathComponent("db", isDirectory: true))
        let orphanCount = try await DatabaseQueue(path: location.databaseURL.path).read { db in
            try Int.fetchOne(db, sql: "SELECT COUNT(*) FROM thread_reply_cache WHERE root_id='root-0'") ?? -1
        }
        XCTAssertEqual(orphanCount, 0)

        var visitor = conversation("a")
        visitor.is_member = nil
        _ = try await repo.applyConversation(visitor, members: visitor.participants, write: context)
        try await save(64)
        let denied = try await repo.cachedThreadWindow("a", rootID: "root-64")
        XCTAssertNil(denied)
        _ = try await repo.applyConversation(conversation("a"), members: [], write: context)
        try await save(64)
        try await repo.revoke("a", reason: .detailForbidden, write: context)
        let revoked = try await repo.cachedThreadWindow("a", rootID: "root-64")
        XCTAssertNil(revoked)
    }

    // MARK: - Helpers

    func openConversation(_ id: String) async throws -> (ChatRepository, ChatWriteContext) {
        let repository = try open()
        let context = try await repository.writeContext()
        _ = try await repository.applyConversation(conversation(id), members: [], write: context)
        return (repository, context)
    }

    func open(_ location: ChatStorageLocation? = nil) throws -> ChatRepository {
        try ChatRepository.open(partition, location: location ?? ChatStorageLocation.directory(root.appendingPathComponent("db", isDirectory: true)),
                                legacyAttemptRoot: legacyRoot)
    }

    func conversation(_ id: String, title: String = "Chat", canWrite: Bool = true,
                              dissolvedAt: String? = nil, unread: Int = 0) -> Conversation {
        let actor = ActorRef(type: "user", id: "u1", display_name: "U1", user_id: "u1", is_stale: nil)
        return Conversation(id: id, title: title, participants: [actor], participant_ids: ["u1"],
                            type: "direct", direct_kind: "user-user", owner_id: "user", creator_id: "user",
                            is_pinned: false, is_muted: false, unread_count: unread,
                            last_message_preview: nil, last_message_at: nil,
                            created_at: "2026-11-01T00:00:00Z", dissolved_at: dissolvedAt,
                            is_member: true, can_write: canWrite)
    }

    func item(_ message: ChatMessage) -> TimelineItem { TimelineItem(type: "message", message: message) }

    func attempt(_ conversationID: String, _ key: String) -> SendAttempt {
        SendAttempt(conversationID: conversationID, sourceMessageID: nil,
                    draft: PendingSend(key: key, content: "unsent", attachments: [], requestBody: Data("{}".utf8)))
    }

    func message(_ n: Int, createdAt: String? = nil, conversation: String = "a",
                         extra: [String: Any] = [:]) throws -> ChatMessage {
        var payload: [String: Any] = ["id": "m\(n)", "conversation_id": conversation,
                                      "sender": ["type": "user", "id": "u1", "display_name": "U1"],
                                      "sender_user_id": "u1", "sender_type": "user",
                                      "content": "message \(n)", "attachments": [],
                                      "delivery_status": "completed",
                                      // Strictly increasing with `n`, so ordering assertions are
                                      // about the store, not about a wrapped clock.
                                      "created_at": createdAt ?? String(format: "2026-11-01T%02d:%02d:%02dZ", n / 3600, (n / 60) % 60, n % 60)]
        for (key, value) in extra { payload[key] = value }
        return try JSONDecoder().decode(ChatMessage.self, from: JSONSerialization.data(withJSONObject: payload))
    }
}
