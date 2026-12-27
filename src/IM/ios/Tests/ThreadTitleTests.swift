import XCTest
@testable import NanoIM

final class ThreadTitleTests: XCTestCase {
    private func makeMessage(
        id: String = "m-root",
        content: String = "",
        attachments: [ChatAttachment] = [],
        interactive: MessageInteractive? = nil
    ) -> ChatMessage {
        ChatMessage(
            id: id,
            conversation_id: "c1",
            sender: ActorRef(type: "user", id: "u1", display_name: "Alice", user_id: "u1"),
            sender_user_id: "u1",
            sender_type: "user",
            content: content,
            attachments: attachments,
            delivery_status: "completed",
            created_at: "2026-12-27T00:00:00Z",
            interactive: interactive
        )
    }

    func testValidateManualThreadTitle() {
        XCTAssertEqual(ChatText.validateManualThreadTitle("  周五上线前   必查项  "), "周五上线前 必查项")
        XCTAssertNil(ChatText.validateManualThreadTitle("   "))
        XCTAssertNil(ChatText.validateManualThreadTitle("line1\nline2"))
        XCTAssertNil(ChatText.validateManualThreadTitle(String(repeating: "a", count: 61)))
        XCTAssertEqual(
            ChatText.validateManualThreadTitle(String(repeating: "a", count: 60)),
            String(repeating: "a", count: 60)
        )
    }

    func testDeriveRootFallbackTitleCleansMarkdownMentionsAndMedia() {
        let participants = [ActorRef(type: "agent", id: "coder", display_name: "Coder", user_id: "u-coder")]
        let mdMsg = makeMessage(content: #"<mention type="user" target_id="u-coder" /> ## **排查** [502](https://x) 超时"# + "\n第二行")
        XCTAssertEqual(ChatText.deriveRootFallbackTitle(root: mdMsg, participants: participants), "排查 502 超时")

        let onlyMention = makeMessage(content: #"<mention type="user" target_id="u-coder" />"#)
        XCTAssertEqual(ChatText.deriveRootFallbackTitle(root: onlyMention, participants: participants), "@Coder")

        let fillerMsg = makeMessage(content: "帮我排查下 https://example.com/logs/123 登录 502 超时")
        XCTAssertEqual(ChatText.deriveRootFallbackTitle(root: fillerMsg, participants: participants), "排查下 登录 502 超时")

        let enFillerMsg = makeMessage(content: "Can you please check https://github.com/org/repo/pull/999 auth timeout")
        XCTAssertEqual(ChatText.deriveRootFallbackTitle(root: enFillerMsg, participants: participants), "check auth timeout")

        let identifierMsg = makeMessage(content: "SqliteError (SQLITE_BUSY) _urgent_")
        XCTAssertEqual(ChatText.deriveRootFallbackTitle(root: identifierMsg, participants: participants), "SqliteError (SQLITE_BUSY) urgent")

        let pdfMsg = makeMessage(attachments: [ChatAttachment(url: "/f/1", content_type: "application/pdf", file_name: "Q3-plan.pdf")])
        XCTAssertEqual(ChatText.deriveRootFallbackTitle(root: pdfMsg, participants: participants), "Q3-plan.pdf")

        let imgMsg = makeMessage(attachments: [ChatAttachment(url: "/i/1", content_type: "image/png", file_name: "s.png")])
        let imgTitle = ChatText.deriveRootFallbackTitle(root: imgMsg, participants: participants)
        XCTAssertTrue(imgTitle == "[图片]" || imgTitle == "[Image]")

        let emptyMsg = makeMessage(content: "   ")
        XCTAssertEqual(ChatText.deriveRootFallbackTitle(root: emptyMsg, participants: participants), "")
    }

    func testChatBannerCarriesThreadTitleWithoutExposingReplyBody() {
        let banner = ChatBanner(
            conversationID: "c1",
            threadRootID: "m-root",
            kind: .messageCompleted,
            fallbackTitle: "项目群",
            threadTitle: "排查登录 502 超时"
        )
        XCTAssertEqual(banner.threadTitle, "排查登录 502 超时")
        XCTAssertTrue(banner.summaryLabel == "回复已完成" || banner.summaryLabel == "Reply ready")
    }
}
