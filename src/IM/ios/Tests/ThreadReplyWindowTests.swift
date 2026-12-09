import XCTest
@testable import NanoIM

final class ThreadReplyWindowTests: XCTestCase {
    private func page(_ values: ClosedRange<Int>, next: String?) -> ThreadPage {
        func message(_ i: Int) -> ChatMessage {
            ChatMessage(id: String(i), conversation_id: "room", sender: ActorRef(type: "user", id: "alice"),
                        sender_user_id: "alice", sender_type: "user", content: "Reply \(i)", attachments: [],
                        delivery_status: "sent", created_at: "now")
        }
        var root = message(0)
        root.thread = ThreadSummary(reply_count: 300, latest_preview: nil, latest_at: nil, participants: [])
        return ThreadPage(root: root, following: true, items: values.map { TimelineItem(type: "message", message: message($0)) },
                          next_before: next)
    }

    func testFirstReadStopsAfterFifteenAndUsesServerCount() async throws {
        let head = page(286...300, next: "root:286")
        let (latest, bridge) = try await ThreadReplyWindow.readLive(.latest) { before, lower, limit in
            XCTAssertNil(before); XCTAssertNil(lower); XCTAssertEqual(limit, 15)
            return head
        }
        var window = ThreadReplyWindow()
        XCTAssertTrue(window.applyLive(latest, bridge: bridge, for: .latest))
        XCTAssertEqual(window.items.count, 15)
        XCTAssertEqual(window.root?.thread?.reply_count, 300)
        XCTAssertEqual(window.nextBefore, "root:286")
    }

    func testLiveBurstBridgesToOldBoundaryAndKeepsAConcurrentEarlierPage() async throws {
        var window = ThreadReplyWindow()
        _ = window.applyLive(page(286...300, next: "root:286"), bridge: [], for: .latest)
        window.retainReadingPosition()
        let fixedRange = window.range
        let (head, bridge) = try await ThreadReplyWindow.readLive(fixedRange) { before, lower, limit in
            XCTAssertEqual(limit, 50); XCTAssertEqual(lower, "root:286")
            switch before {
            case nil: return self.page(312...361, next: "root:312")
            case "root:312": return self.page(286...311, next: nil)
            default: throw URLError(.badURL)
            }
        }
        XCTAssertTrue(window.prepend(page(271...285, next: "root:271"), before: "root:286"))
        XCTAssertTrue(window.applyLive(head, bridge: bridge, for: fixedRange))
        XCTAssertEqual(window.items.map(\.id), (271...361).map(String.init))
        XCTAssertEqual(window.range, .retained(from: "root:312"))
        XCTAssertEqual(window.nextBefore, "root:271")
        XCTAssertFalse(window.prepend(page(271...285, next: "root:271"), before: "root:286"))
        // The next burst only reconciles the recent segment, even after the reader turns many pages.
        XCTAssertTrue(window.prepend(page(256...270, next: "root:256"), before: "root:271"))
        XCTAssertEqual(window.range, .retained(from: "root:312"))
    }

    func testDeletedBoundaryAndOldHeadReadCannotReplaceReaderHistory() {
        var window = ThreadReplyWindow()
        _ = window.applyLive(page(286...300, next: "root:286"), bridge: [], for: .latest)
        window.retainReadingPosition()
        XCTAssertFalse(window.applyLive(page(287...301, next: "root:287"), bridge: [], for: .latest))
        XCTAssertTrue(window.prepend(page(271...285, next: "root:271"), before: "root:286"))
        XCTAssertTrue(window.applyLive(page(287...301, next: nil), bridge: [], for: .retained(from: "root:286")))
        XCTAssertEqual(window.items.map(\.id), ((271...285).map(String.init) + (287...301).map(String.init)))
        XCTAssertEqual(window.nextBefore, "root:271")
    }
}
