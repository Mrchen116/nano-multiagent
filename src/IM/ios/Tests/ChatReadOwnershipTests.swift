import Observation
import os
import XCTest
@testable import NanoIM

extension ChatLocalFirstTests {
    func testNewReadStartsCleanAndOldWindowRetainsOnlyItsOwnThreadUpdates() async throws {
        let (store, _) = try await seededStore(conversations: ["a", "b"], messages: 0)
        defer { store.resetProjection() }
        let a = try await store.readRequest()
        let b = try await store.readRequest()
        store.receipts.begin(a, in: "a")
        store.receipts.begin(b, in: "b")
        store.receipts.observeRead("a", rootID: "root", remaining: 2)
        XCTAssertEqual(store.receipts.counts(for: a), ["root": 2])
        XCTAssertEqual(store.receipts.counts(for: b), [:])
        store.receipts.end(a)
        XCTAssertNil(store.receipts.counts(for: a))

        let fresh = try await store.readRequest()
        store.receipts.begin(fresh, in: "a")
        XCTAssertEqual(store.receipts.counts(for: fresh), [:])
        store.receipts.end(fresh)
        store.receipts.end(b)
    }

    func testDraftEditingDoesNotWakeTimelineButDiscardDoes() async throws {
        let (store, _) = try await seededStore(conversations: ["a"], messages: 1)
        defer { store.resetProjection() }
        await store.loadLocalTimeline("a")
        let changed = OSAllocatedUnfairLock(initialState: false)
        withObservationTracking {
            _ = store.history.timelines["a"]
        } onChange: {
            changed.withLock { $0 = true }
        }
        store.setDraft("a", "writing")
        XCTAssertFalse(changed.withLock { $0 })
        store.history.discard("m1", in: "a")
        XCTAssertTrue(changed.withLock { $0 })
        XCTAssertEqual(store.history.timelines["a"]?.count, 0)
    }

    func testStopRetiresReadButKeepsSendOwnerUntilReset() async throws {
        let (store, _) = try await seededStore(conversations: ["a"], messages: 0)
        let request = try await store.readRequest()
        let owner = store.sendEpoch
        store.stop()
        let accepted = await store.isCurrent(request)
        XCTAssertFalse(accepted)
        XCTAssertEqual(store.sendEpoch, owner)
        store.resetProjection()
        XCTAssertNotEqual(store.sendEpoch, owner)
    }
}

@MainActor
extension ChatConversationSync {
    func editFirstConversation(_ change: (inout Conversation) -> Void) {
        var rows = conversations
        change(&rows[0])
        projectList(rows)
    }
}

extension ChatLocalFirstTests {
    func testNetworkVisitorRemainsHiddenUntilDetailResolvesAndSnapshotRevokesOnlyMissing() async {
        let access = ChatAccessRecovery()
        access.restoreRevocations(["visitor", "old"])
        access.beginChecking("visitor")
        access.beginChecking("gone")
        access.reconcileNetworkAccess(allowed: ["visitor"])
        access.finishNetworkAccess(pendingDetail: "visitor")
        XCTAssertFalse(access.canRead("visitor"))
        XCTAssertFalse(access.canRead("gone"))
        XCTAssertFalse(access.canRead("old"))
        access.allow("visitor")
        XCTAssertTrue(access.canRead("visitor"))

        access.beginChecking("member")
        access.beginChecking("missing")
        access.admitMembers(["member", "visitor"])
        access.finishSnapshot(members: ["member", "visitor"], revoked: ["gone"])
        XCTAssertEqual(access.revokedChats, ["old", "gone", "missing"])
        XCTAssertTrue(access.checkingAccess.isEmpty)
        XCTAssertTrue(access.canRead("member"))
        XCTAssertTrue(access.canRead("visitor"))
    }
}
