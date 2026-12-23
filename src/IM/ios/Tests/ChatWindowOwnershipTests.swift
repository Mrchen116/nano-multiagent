import XCTest
@testable import NanoIM

@MainActor
final class ChatWindowOwnershipTests: XCTestCase {
    func testOlderCleanupCannotEraseNewWindowAndLatestCancelsCapturedAnchor() async {
        let reader = ChatTimelineReader()
        reader.recordReadingPosition("anchor", in: "chat")
        reader.before["chat"] = "old"
        reader.olderNeedsNetwork.insert("chat")
        reader.receivedTimelineResults.insert("chat")
        reader.before["other"] = "unrelated"

        XCTAssertTrue(reader.advanceCleanup("chat", revision: 3))
        XCTAssertNil(reader.before["chat"])
        XCTAssertFalse(reader.olderNeedsNetwork.contains("chat"))
        XCTAssertFalse(reader.receivedTimelineResults.contains("chat"))
        XCTAssertEqual(reader.pendingReadingPositions["chat"], "anchor")
        XCTAssertEqual(reader.before["other"], "unrelated")

        reader.before["chat"] = "new"
        XCTAssertFalse(reader.advanceCleanup("chat", revision: 2))
        XCTAssertFalse(reader.advanceCleanup("chat", revision: 3))
        XCTAssertEqual(reader.before["chat"], "new")
        reader.recordReadingPosition(nil, in: "chat")
        XCTAssertNil(reader.pendingReadingPositions["chat"])
        XCTAssertTrue(reader.advanceCleanup("chat", revision: 4))
        XCTAssertNil(reader.pendingReadingPositions["chat"])
    }

    func testResetRetiresDiscardedIDsAndCleanupRevisionsOnlyAtOwnerBoundary() async {
        let reader = ChatTimelineReader()
        reader.discard("removed", in: "chat")
        XCTAssertTrue(reader.advanceCleanup("chat", revision: 6))
        reader.hide("chat")
        XCTAssertTrue(reader.discarded.contains("removed"))
        XCTAssertEqual(reader.executionCleanupRevisions["chat"], 6)
        reader.reset()
        XCTAssertTrue(reader.discarded.isEmpty)
        XCTAssertTrue(reader.executionCleanupRevisions.isEmpty)
    }
}
