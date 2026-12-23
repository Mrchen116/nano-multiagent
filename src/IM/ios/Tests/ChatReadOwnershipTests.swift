import Observation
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
        let changed = expectation(description: "timeline observation")
        changed.isInverted = true
        withObservationTracking {
            _ = store.history.timelines["a"]
        } onChange: {
            changed.fulfill()
        }
        store.setDraft("a", "writing")
        await fulfillment(of: [changed], timeout: 0.05)
        let removed = expectation(description: "actual timeline mutation")
        withObservationTracking {
            _ = store.history.timelines["a"]
        } onChange: {
            removed.fulfill()
        }
        store.history.discard("m1", in: "a")
        await fulfillment(of: [removed], timeout: 1)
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
