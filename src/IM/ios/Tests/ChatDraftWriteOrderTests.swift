import XCTest
@testable import NanoIM

@MainActor
final class ChatDraftWriteOrderTests: XCTestCase {
    func testPendingFailureDoesNotOvertakePriorFlushOrBlockNextEdit() async throws {
        let composer = ChatComposerDrafts()
        var writes: [String] = []
        let (gate, release) = AsyncStream<Void>.makeStream()
        let flush = composer.enqueueFlush {
            for await _ in gate { break }
            writes.append("old")
        }
        let pending = composer.enqueuePending {
            writes.append("pending")
            throw CancellationError()
        }
        let edit = composer.enqueueFlush {
            writes.append("new")
        }
        release.yield(())
        release.finish()
        await edit.value
        XCTAssertEqual(writes, ["old", "pending", "new"])
        await flush.value
        do {
            try await pending.value
            XCTFail("The pending caller must see its write failure")
        } catch is CancellationError {}
    }

    func testThreadAndMainEditsDoNotReplaceOneAnother() async {
        let composer = ChatComposerDrafts()
        composer.edit("chat", "main")
        composer.setThreadDraft(conversationID: "chat", rootMessageID: "root", text: "reply")
        composer.setThreadDraft(conversationID: "chat", rootMessageID: "other", text: "another")
        composer.setThreadDraft(conversationID: "chat", rootMessageID: "root", text: "")
        XCTAssertEqual(composer.drafts["chat"], "main")
        XCTAssertEqual(composer.threadDraft(conversationID: "chat", rootMessageID: "other"), "another")
        XCTAssertEqual(composer.threadDraft(conversationID: "chat", rootMessageID: "root"), "")
        composer.reset()
        XCTAssertTrue(composer.drafts.isEmpty)
        XCTAssertTrue(composer.threadDrafts.isEmpty)
    }
}
