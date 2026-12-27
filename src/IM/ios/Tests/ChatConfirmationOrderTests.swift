import XCTest
@testable import NanoIM

extension ChatLocalFirstTests {
    func testHTTPConfirmationFollowedByEchoKeepsIdentityAndDoesNotReplayThreadReply() async throws {
        let (store, _) = try await seededStore(conversations: ["a"], messages: 1)
        defer { store.resetProjection() }
        var reply = try message(2, conversation: "a")
        reply.thread_root_message_id = "m1"
        let key = "attempt-before-echo"
        let scope = ChatStore.threadScopeKey(conversationID: "a", rootMessageID: "m1")
        await store.convergeOptimistic(key: key, message: reply, cleanupRevision: 0)
        XCTAssertEqual(store.outbox.visualKey(for: reply), key)
        XCTAssertEqual(store.outbox.drainLiveThreadConfirmations(scopeKey: scope).map(\.id), [reply.id])

        let echo = UserEvent(
            op: "event",
            event_type: "message.created",
            event_id: 900,
            conversation_id: "a",
            data: .object([
                "conversation_id": .string("a"),
                "message_id": .string(reply.id),
                "sender_user_id": .string(store.user.id),
                "sender_type": .string("user"),
                "thread_root_message_id": .string("m1"),
                "client_idempotency_key": .string(key),
            ]),
            notification_hint: nil
        )
        await store.consume(echo)
        XCTAssertEqual(store.outbox.liveThreadConfirmationSeq[scope], 1)
        XCTAssertTrue(store.outbox.drainLiveThreadConfirmations(scopeKey: scope).isEmpty)
        XCTAssertEqual(store.outbox.visualKey(for: reply), key)
    }

    func testSameScopeHasOneDrainWhileAnotherScopeCanProceed() async {
        let pipeline = ChatSendPipeline()
        let (gate, release) = AsyncStream<Void>.makeStream()
        var order: [String] = []
        pipeline.drain(scope: "a::") {
            for await _ in gate { break }
            order.append("main")
            return false
        }
        pipeline.drain(scope: "a::") {
            XCTFail("Two concurrent drains could POST the same attempt")
            return false
        }
        pipeline.drain(scope: "a::root") {
            order.append("reply")
            return false
        }
        await pipeline.waitForDrain("a::root")
        release.finish()
        await pipeline.waitForDrain("a::")
        XCTAssertEqual(order, ["reply", "main"])
    }
}
