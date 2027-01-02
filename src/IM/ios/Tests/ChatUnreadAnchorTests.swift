import CoreGraphics
import Foundation
import XCTest
@testable import NanoIM

@MainActor
final class ChatUnreadAnchorTests: XCTestCase {
    private func sampleMessage(
        id: String,
        senderUserID: String = "agent:helper",
        senderType: String = "agent"
    ) -> ChatMessage {
        ChatMessage(
            id: id,
            conversation_id: "chat-1",
            sender: ActorRef(avatar_id: nil, type: senderType, id: senderUserID, display_name: "Helper"),
            sender_user_id: senderUserID,
            sender_type: senderType,
            content: "body \(id)",
            attachments: [],
            delivery_status: "completed",
            created_at: "2026-12-24T10:00:00Z",
            permission_requests: []
        )
    }

    func testEntryOnceAnchorsToFirstUnreadAndNeverReanchorsMidRead() {
        var anchor = ChatUnreadAnchorState()
        anchor.reset(scopeKey: "chat-1", expectingUnread: true, hasExplicitTarget: false)
        XCTAssertTrue(anchor.shouldSuppressInitialRead)
        XCTAssertTrue(anchor.shouldDeferBottomAnchor)

        // First server response with m2 as first unread -> anchors once.
        let firstAction = anchor.evaluate(
            firstUnreadMessageID: "m2",
            serverHydrated: true,
            loadedMessageIDs: ["m1", "m2", "m3"],
            hasMoreOlder: false,
            isLoadingOlder: false,
            maxAutoPages: 3
        )
        XCTAssertEqual(firstAction, .anchor(targetID: "m2"))
        XCTAssertEqual(anchor.phase, .anchored)
        XCTAssertEqual(anchor.entryFirstUnreadID, "m2")
        XCTAssertTrue(anchor.shouldSuppressInitialRead)

        // Release initial-read shield after settle.
        anchor.finishSettling()
        XCTAssertFalse(anchor.shouldSuppressInitialRead)
        XCTAssertFalse(anchor.shouldDeferBottomAnchor)

        // Subsequent refetch / new message arrival / cross-device read MUST NEVER re-anchor,
        // and divider remains latched for the entire visit.
        let refetchAction = anchor.evaluate(
            firstUnreadMessageID: "m3",
            serverHydrated: true,
            loadedMessageIDs: ["m1", "m2", "m3", "m4"],
            hasMoreOlder: false,
            isLoadingOlder: false,
            maxAutoPages: 3
        )
        XCTAssertEqual(refetchAction, .none)
        XCTAssertEqual(anchor.entryFirstUnreadID, "m2")

        let crossDeviceReadAction = anchor.evaluate(
            firstUnreadMessageID: nil,
            serverHydrated: true,
            loadedMessageIDs: ["m1", "m2", "m3", "m4"],
            hasMoreOlder: false,
            isLoadingOlder: false,
            maxAutoPages: 3
        )
        XCTAssertEqual(crossDeviceReadAction, .none)
        XCTAssertEqual(anchor.entryFirstUnreadID, "m2")
    }

    func testUserScrollDuringCachedFirstPaintTripsSkippedAndPassivelyLatchesDivider() {
        var anchor = ChatUnreadAnchorState()
        anchor.reset(scopeKey: "chat-cached", expectingUnread: true, hasExplicitTarget: false)
        XCTAssertTrue(anchor.shouldSuppressInitialRead)

        // User scrolls cached paint before online response returns -> trips skipped immediately.
        XCTAssertTrue(anchor.tripUserScroll())
        XCTAssertEqual(anchor.phase, .skipped)
        XCTAssertFalse(anchor.shouldSuppressInitialRead)
        XCTAssertFalse(anchor.shouldDeferBottomAnchor)

        // Online response arrives later -> divider passively latches, zero scroll hijack!
        let action = anchor.evaluate(
            firstUnreadMessageID: "m2",
            serverHydrated: true,
            loadedMessageIDs: ["m1", "m2", "m3"],
            hasMoreOlder: false,
            isLoadingOlder: false,
            maxAutoPages: 3
        )
        XCTAssertEqual(action, .none)
        XCTAssertEqual(anchor.entryFirstUnreadID, "m2")
    }

    func testBoundedAutoPagingCapsAtMaxPagesAndFallsBackHonestly() {
        var anchor = ChatUnreadAnchorState()
        anchor.reset(scopeKey: "thread-deep", expectingUnread: true, hasExplicitTarget: false)

        let p1 = anchor.evaluate(
            firstUnreadMessageID: "r-ancient",
            serverHydrated: true,
            loadedMessageIDs: ["r10", "r11"],
            hasMoreOlder: true,
            isLoadingOlder: false,
            maxAutoPages: 2
        )
        XCTAssertEqual(p1, .fetchOlder(oldestID: "r10"))
        XCTAssertEqual(anchor.phase, .paging)

        let p2 = anchor.evaluate(
            firstUnreadMessageID: "r-ancient",
            serverHydrated: true,
            loadedMessageIDs: ["r5", "r6", "r10", "r11"],
            hasMoreOlder: true,
            isLoadingOlder: false,
            maxAutoPages: 2
        )
        XCTAssertEqual(p2, .fetchOlder(oldestID: "r5"))

        // Page cap reached -> anchors honestly to earliest loaded message instead of looping.
        let p3 = anchor.evaluate(
            firstUnreadMessageID: "r-ancient",
            serverHydrated: true,
            loadedMessageIDs: ["r1", "r2", "r5", "r6", "r10", "r11"],
            hasMoreOlder: true,
            isLoadingOlder: false,
            maxAutoPages: 2
        )
        XCTAssertEqual(p3, .anchor(targetID: "r1"))
        XCTAssertEqual(anchor.phase, .anchored)
        XCTAssertEqual(anchor.entryFirstUnreadID, "r1")
    }

    func testBottomEdgeVisibilityProtectsTallSingleUnreadReplyFromClearingOnEntry() {
        let tracker = ChatVisibleReceiptTracker()
        let viewport = CGRect(x: 0, y: 0, width: 390, height: 600)
        tracker.updateViewport(viewport)

        let m1 = sampleMessage(id: "m1")
        let mLong = sampleMessage(id: "m_long")
        let messages = [m1, mLong]

        // m1 sits above viewport; m_long starts at y=40 and extends to y=1240 (beyond 600pt viewport).
        tracker.rowChanged("m1", frame: CGRect(x: 0, y: -200, width: 390, height: 180))
        tracker.rowChanged("m_long", frame: CGRect(x: 0, y: 40, width: 390, height: 1200))

        // Per-message read receipt visibility (>= 44pt) sees m_long,
        // but bottom-edge personal watermark MUST NOT include m_long yet!
        XCTAssertTrue(tracker.visibleIDs.contains("m_long"))
        XCTAssertFalse(tracker.bottomVisibleIDs.contains("m_long"))
        XCTAssertEqual(
            ChatVisibleReceiptTracker.latestBottomVisibleMessageID(bottomVisibleIDs: tracker.bottomVisibleIDs, in: messages),
            "m1"
        )
        XCTAssertEqual(
            ChatUnreadAnchorMetrics.countUnreadBelowViewport(
                messages: messages,
                entryFirstUnreadID: "m_long",
                lastWatermarkID: "m1",
                bottomVisibleIDs: tracker.bottomVisibleIDs,
                selfUserID: "u-viewer"
            ),
            1
        )

        // Once user scrolls down so m_long's bottom edge (580) enters viewport (<= 608), watermark advances.
        tracker.rowChanged("m_long", frame: CGRect(x: 0, y: -620, width: 390, height: 1200))
        XCTAssertTrue(tracker.bottomVisibleIDs.contains("m_long"))
        XCTAssertEqual(
            ChatVisibleReceiptTracker.latestBottomVisibleMessageID(bottomVisibleIDs: tracker.bottomVisibleIDs, in: messages),
            "m_long"
        )
        XCTAssertEqual(
            ChatUnreadAnchorMetrics.countUnreadBelowViewport(
                messages: messages,
                entryFirstUnreadID: "m_long",
                lastWatermarkID: "m_long",
                bottomVisibleIDs: tracker.bottomVisibleIDs,
                selfUserID: "u-viewer"
            ),
            0
        )
    }

    func testDecodesMessagePageAndThreadPageUnreadAnchorMetadataWithLegacyCompatibility() throws {
        let messagePageJSON = Data(#"{"items":[],"next_before_message_id":null,"viewer_last_read_message_id":"m1","first_unread_message_id":"m2"}"#.utf8)
        let messagePage = try JSONDecoder().decode(MessagePage.self, from: messagePageJSON)
        XCTAssertEqual(messagePage.viewer_last_read_message_id, "m1")
        XCTAssertEqual(messagePage.first_unread_message_id, "m2")

        let legacyPage = try JSONDecoder().decode(MessagePage.self, from: Data(#"{"items":[]}"#.utf8))
        XCTAssertNil(legacyPage.viewer_last_read_message_id)
        XCTAssertNil(legacyPage.first_unread_message_id)

        let root = sampleMessage(id: "root-1")
        let reply = sampleMessage(id: "r2")
        var window = ThreadReplyWindow()
        let threadPage = ThreadPage(
            root: root,
            following: true,
            items: [TimelineItem(type: "message", message: reply)],
            next_before: nil,
            viewer_last_read_message_id: "r1",
            first_unread_message_id: "r2",
            unread_count: 1
        )
        XCTAssertTrue(window.applyLive(threadPage, bridge: [], for: .latest))
        XCTAssertTrue(window.hasCapturedInitialUnread)
        XCTAssertEqual(window.initialFirstUnreadMessageID, "r2")
        XCTAssertEqual(window.initialUnreadCount, 1)

        // Subsequent live refresh clearing unread does not overwrite the captured entry unread anchor.
        let clearedPage = ThreadPage(
            root: root,
            following: true,
            items: [TimelineItem(type: "message", message: reply)],
            next_before: nil,
            viewer_last_read_message_id: "r2",
            first_unread_message_id: nil,
            unread_count: 0
        )
        XCTAssertTrue(window.applyLive(clearedPage, bridge: [], for: .latest))
        XCTAssertEqual(window.initialFirstUnreadMessageID, "r2")
    }

    func testScrollPolicyLocatePreservesTopClearanceForFloatingUnreadThreadPill() {
        var policy = ChatScrollPolicy()
        policy.locate("m_unread", viewportY: 56)
        XCTAssertEqual(policy.intent, .history)
        XCTAssertEqual(policy.anchor?.id, "m_unread")
        XCTAssertEqual(policy.anchor?.viewportY, 56)
    }

    func testThreadExpectingUnreadWaitsForServerHydrationEvenWithStaleZeroCount() {
        var anchor = ChatUnreadAnchorState()
        anchor.reset(scopeKey: "chat-1:root-stale", expectingUnread: true, hasExplicitTarget: false)
        XCTAssertTrue(anchor.shouldSuppressInitialRead)
        XCTAssertTrue(anchor.shouldDeferBottomAnchor)

        // Before server confirms, evaluate with serverHydrated: false keeps read/bottom suppressed.
        let pendingAction = anchor.evaluate(
            firstUnreadMessageID: nil,
            serverHydrated: false,
            loadedMessageIDs: ["r1", "r2"],
            hasMoreOlder: false,
            isLoadingOlder: false,
            maxAutoPages: 6
        )
        XCTAssertEqual(pendingAction, .none)
        XCTAssertTrue(anchor.shouldSuppressInitialRead)

        // Once server confirms unread "r2", anchors cleanly without premature clear.
        let anchorAction = anchor.evaluate(
            firstUnreadMessageID: "r2",
            serverHydrated: true,
            loadedMessageIDs: ["r1", "r2"],
            hasMoreOlder: false,
            isLoadingOlder: false,
            maxAutoPages: 6
        )
        XCTAssertEqual(anchorAction, .anchor(targetID: "r2"))
    }

    func testLiveBookmarkRecordsSingleDividerAndClearBookmarkPreventsEntryResurrection() {
        var anchor = ChatUnreadAnchorState()
        anchor.reset(scopeKey: "chat-bookmark", expectingUnread: true, hasExplicitTarget: false)

        // Entry with unread m2 latches divider and anchors once.
        let entryAction = anchor.evaluate(
            firstUnreadMessageID: "m2",
            serverHydrated: true,
            loadedMessageIDs: ["m1", "m2"],
            hasMoreOlder: false,
            isLoadingOlder: false,
            maxAutoPages: 3
        )
        XCTAssertEqual(entryAction, .anchor(targetID: "m2"))
        XCTAssertEqual(anchor.entryFirstUnreadID, "m2")
        anchor.finishSettling()

        // User sends a new message -> clearBookmark removes entry divider and prevents resurrection on re-evaluate.
        anchor.clearBookmark()
        XCTAssertNil(anchor.entryFirstUnreadID)
        let afterSendAction = anchor.evaluate(
            firstUnreadMessageID: "m2",
            serverHydrated: true,
            loadedMessageIDs: ["m1", "m2", "m3-self"],
            hasMoreOlder: false,
            isLoadingOlder: false,
            maxAutoPages: 3
        )
        XCTAssertEqual(afterSendAction, .none)
        XCTAssertNil(anchor.entryFirstUnreadID)

        // Later scrolled up / backgrounded arrival sets a fresh single live bookmark without stacking.
        anchor.recordLiveUnreadBookmark("m4-peer")
        anchor.recordLiveUnreadBookmark("m5-peer")
        XCTAssertEqual(anchor.entryFirstUnreadID, "m4-peer")

        // Sending again clears the live bookmark cleanly.
        anchor.clearBookmark()
        XCTAssertNil(anchor.entryFirstUnreadID)
    }

    func testThreadReplyWindowTracksLiveUnreadCountAndRefreshEpochSeparatelyFromInitial() {
        let root = sampleMessage(id: "root-retry")
        let r1 = sampleMessage(id: "r1")
        var window = ThreadReplyWindow()

        let initialPage = ThreadPage(
            root: root,
            following: true,
            items: [TimelineItem(type: "message", message: r1)],
            next_before: nil,
            viewer_last_read_message_id: nil,
            first_unread_message_id: nil,
            unread_count: 0
        )
        XCTAssertTrue(window.applyLive(initialPage, bridge: [], for: .latest))
        XCTAssertEqual(window.initialUnreadCount, 0)
        XCTAssertEqual(window.latestUnreadCount, 0)
        XCTAssertEqual(window.unreadRefreshEpoch, 0)

        // Streaming completion adds late @mention unread on same message ID r1.
        let lateUnreadPage = ThreadPage(
            root: root,
            following: true,
            items: [TimelineItem(type: "message", message: r1)],
            next_before: nil,
            viewer_last_read_message_id: "r1",
            first_unread_message_id: "r1",
            unread_count: 1
        )
        XCTAssertTrue(window.applyLive(lateUnreadPage, bridge: [], for: .latest))
        XCTAssertEqual(window.initialUnreadCount, 0)
        XCTAssertNil(window.initialFirstUnreadMessageID)
        XCTAssertEqual(window.latestUnreadCount, 1)
        XCTAssertEqual(window.unreadRefreshEpoch, 1)
    }

    func testThreadIncomingReplyTrackerIgnoresPreHydrationAndPrependedOlderPages() {
        var tracker = ThreadIncomingReplyTracker()
        let old1 = sampleMessage(id: "r-old-1", senderUserID: "u-peer")
        let old2 = sampleMessage(id: "r-old-2", senderUserID: "u-peer")
        let r1 = sampleMessage(id: "r1", senderUserID: "u-peer")
        let r2 = sampleMessage(id: "r2", senderUserID: "u-peer")
        let selfReply = sampleMessage(id: "r3-self", senderUserID: "u-self")
        let liveNew = sampleMessage(id: "r4-new", senderUserID: "u-peer")

        // Cached replies arriving before server hydration must not initialize or trigger live bookmarks.
        XCTAssertTrue(tracker.observe(replies: [r1], serverHydrated: false, selfUserID: "u-self").isEmpty)
        XCTAssertFalse(tracker.initialized)

        // First server-hydrated snapshot establishes seen baseline without fabricating live incoming.
        XCTAssertTrue(tracker.observe(replies: [r1, r2], serverHydrated: true, selfUserID: "u-self").isEmpty)
        XCTAssertTrue(tracker.initialized)

        // Prepending older history pages while scrolled up must NOT report older messages as live incoming.
        let afterPrepend = tracker.observe(
            replies: [old1, old2, r1, r2],
            serverHydrated: true,
            selfUserID: "u-self"
        )
        XCTAssertTrue(afterPrepend.isEmpty)

        // Own tail reply is ignored; subsequent peer tail reply is reported as the first live incoming message.
        let afterSelf = tracker.observe(
            replies: [old1, old2, r1, r2, selfReply],
            serverHydrated: true,
            selfUserID: "u-self"
        )
        XCTAssertTrue(afterSelf.isEmpty)

        let afterLive = tracker.observe(
            replies: [old1, old2, r1, r2, selfReply, liveNew],
            serverHydrated: true,
            selfUserID: "u-self"
        )
        XCTAssertEqual(afterLive.map(\.id), ["r4-new"])
    }
}
