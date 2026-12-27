import XCTest
@testable import NanoIM

final class TimelineTests: XCTestCase {
    func testOverlappingRecoveryPagesReplaceContentAndRespectDiscardedMessages() throws {
        let first = try item("one", content: "partial")
        let final = try item("one", content: "complete")
        let deleted = try item("discard", content: "provisional")
        let old = try item("older", content: "history")
        let merged = TimelineMerge.merge(current: [first, deleted], page: [final], older: false, discarded: ["discard"])
        let replay = TimelineMerge.merge(current: merged, page: [final], older: false, discarded: ["discard"])
        XCTAssertEqual(replay.map(\.id), ["one"])
        XCTAssertEqual(replay[0].message?.content, "complete")
        XCTAssertEqual(TimelineMerge.merge(current: replay, page: [old, final], older: true, discarded: []).map(\.id), ["older", "one"])
    }
    func testLateConfigurationBoundaryPrecedesItsAlreadyCachedRequest() throws {
        let firstReply = try item("m1-reply", content: "42", createdAt: "2026-10-05T07:40:00Z")
        let secondRequest = try item("m2-request", content: "19 + 23", createdAt: "2026-10-05T07:41:00Z")
        let secondReply = try item("m2-reply", content: "42", createdAt: "2026-10-05T07:42:05Z")
        let boundary = TimelineItem(type: "agent_config_changed", boundaryID: "config-v10", before_message_id: secondRequest.id, applied_at: "2026-10-05T07:42:04Z")
        let merged = TimelineMerge.merge(current: [firstReply, secondRequest], page: [firstReply, boundary, secondRequest, secondReply], older: false, discarded: [])
        XCTAssertEqual(merged.map(\.id), ["m1-reply", "config-v10", "m2-request", "m2-reply"])
        let replay = TimelineMerge.merge(current: merged, page: [boundary, secondRequest, secondReply], older: false, discarded: [])
        XCTAssertEqual(replay.map(\.id), merged.map(\.id))
    }
    func testTimeSeparatorsGroupNearbyMessagesAndKeepDayChanges() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        let items = try [
            item("first", content: "one", createdAt: "2026-10-21T23:58:00Z"),
            item("nearby", content: "two", createdAt: "2026-10-21T23:59:00Z"),
            item("new-day", content: "three", createdAt: "2026-10-22T00:00:00Z"),
            item("short-gap", content: "four", createdAt: "2026-10-22T00:04:59Z"),
            item("five-minutes", content: "five", createdAt: "2026-10-22T00:09:59Z"),
            item("fractional", content: "six", createdAt: "2026-10-22T00:10:00.123Z")
        ]
        XCTAssertEqual(ChatTimelinePresentation.timestampMessageIDs(in: items, calendar: calendar), ["first", "new-day", "five-minutes"])
        let boundary = TimelineItem(type: "agent_config_changed", boundaryID: "config", before_message_id: "nearby")
        XCTAssertEqual(ChatTimelinePresentation.timestampMessageIDs(in: [items[0], boundary, items[1]], calendar: calendar), ["first"])
    }
    func testDirectAgentHandlingClearsOnAnySubsequentAgentReplyOrFailureNotice() throws {
        let old = try dmItem("old", senderType: "user", senderUserID: "me", agentHandling: "waiting")
        let latest = try dmItem("new", senderType: "user", senderUserID: "me", agentHandling: "accepted")
        let thinking = try dmItem("think", senderType: "user", senderUserID: "me", agentHandling: "thinking")
        let unquotedReply = try dmItem("r1", senderType: "agent", senderUserID: "agent-u")
        let quotedOldReply = try dmItem("r2", senderType: "agent", senderUserID: "agent-u", replyToMessageID: "old")
        let threadReply = try dmItem("r3", senderType: "agent", senderUserID: "agent-u", threadRootID: "old")
        let newest = try dmItem("newest", senderType: "user", senderUserID: "me", agentHandling: "waiting")
        let failureNotice = try dmItem("fn1", senderType: "system", senderUserID: "system", systemNoticeKind: "agent_processing_failed")
        let failedSend = try dmItem("fail", senderType: "user", senderUserID: "me", deliveryStatus: "failed", agentHandling: "waiting")

        XCTAssertEqual(ChatTimelinePresentation.directAgentHandling(in: [old], selfUserID: "me", isOffline: true), .offline)
        XCTAssertEqual(ChatTimelinePresentation.directAgentHandling(in: [old, latest], selfUserID: "me", isOffline: true), .accepted)
        XCTAssertEqual(ChatTimelinePresentation.directAgentHandling(in: [thinking], selfUserID: "me", isOffline: false), .thinking(messageID: "think"))
        XCTAssertEqual(ChatTimelinePresentation.directAgentHandling(in: [thinking], selfUserID: "me", isOffline: true), .accepted)

        // Any subsequent main-timeline agent reply clears waiting regardless of reply_to.
        XCTAssertNil(ChatTimelinePresentation.directAgentHandling(in: [old, latest, unquotedReply], selfUserID: "me", isOffline: false))
        XCTAssertNil(ChatTimelinePresentation.directAgentHandling(in: [old, latest, quotedOldReply], selfUserID: "me", isOffline: false))
        XCTAssertNil(ChatTimelinePresentation.directAgentHandling(in: [old, thinking, unquotedReply], selfUserID: "me", isOffline: false))

        // A new human message sent after an agent reply shows its own waiting status.
        XCTAssertEqual(ChatTimelinePresentation.directAgentHandling(in: [old, latest, unquotedReply, newest], selfUserID: "me", isOffline: false), .waiting)

        // Thread replies do not clear the main DM waiting line, while terminal failure notices do.
        XCTAssertEqual(ChatTimelinePresentation.directAgentHandling(in: [latest, threadReply], selfUserID: "me", isOffline: false), .accepted)
        XCTAssertNil(ChatTimelinePresentation.directAgentHandling(in: [latest, failureNotice], selfUserID: "me", isOffline: false))

        // Failed sends, other senders, and unavailable agents never show waiting.
        XCTAssertNil(ChatTimelinePresentation.directAgentHandling(in: [old, failedSend], selfUserID: "me", isOffline: false))
        XCTAssertNil(ChatTimelinePresentation.directAgentHandling(in: [old], selfUserID: "other", isOffline: false))
        XCTAssertNil(ChatTimelinePresentation.directAgentHandling(in: [latest], selfUserID: "me", isOffline: false, isUnavailable: true))
    }
    private func item(_ id: String, content: String, createdAt: String = "2026-01-01") throws -> TimelineItem {
        let payload: [String: Any] = ["type":"message", "message":["id":id,"conversation_id":"chat","sender":["type":"agent","id":"agent"],"sender_user_id":"user","sender_type":"agent","content":content,"attachments":[],"delivery_status":"running","created_at":createdAt]]
        return try JSONDecoder().decode(TimelineItem.self, from: JSONSerialization.data(withJSONObject: payload))
    }
    private func dmItem(
        _ id: String,
        senderType: String,
        senderUserID: String,
        deliveryStatus: String = "completed",
        agentHandling: String? = nil,
        replyToMessageID: String? = nil,
        threadRootID: String? = nil,
        systemNoticeKind: String? = nil
    ) throws -> TimelineItem {
        var message: [String: Any] = [
            "id": id,
            "conversation_id": "chat",
            "sender": ["type": senderType, "id": senderUserID],
            "sender_user_id": senderUserID,
            "sender_type": senderType,
            "content": id,
            "attachments": [],
            "delivery_status": deliveryStatus,
            "created_at": "2026-01-01T00:00:00Z",
        ]
        if let agentHandling { message["agent_handling"] = agentHandling }
        if let replyToMessageID {
            message["reply_to"] = [
                "message_id": replyToMessageID,
                "sender": ["type": "user", "id": "me"],
                "content": "quoted",
                "attachments": [],
            ]
        }
        if let threadRootID { message["thread_root_message_id"] = threadRootID }
        if let systemNoticeKind { message["system_notice"] = ["kind": systemNoticeKind] }
        let payload: [String: Any] = ["type": "message", "message": message]
        return try JSONDecoder().decode(TimelineItem.self, from: JSONSerialization.data(withJSONObject: payload))
    }
}
