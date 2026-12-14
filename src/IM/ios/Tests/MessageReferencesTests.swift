import XCTest
@testable import NanoIM

final class MessageReferencesTests: XCTestCase {
    private struct VectorFile: Decodable {
        struct ExpectedRef: Decodable {
            let conversation_id: String
            let message_id: String
            let thread_root_message_id: String?
            let canonical_url: String
            let standalone: Bool
        }
        struct TestCase: Decodable {
            let name: String
            let text: String
            let references: [ExpectedRef]
            let foldedLines: [Int]
            let previewSanitized: String
        }
        let origin: String
        let maxCardsPerMessage: Int
        let placeholderToken: String
        let cases: [TestCase]
    }

    func testSharedMessageReferenceVectorsMatchExactly() throws {
        let testFileURL = URL(fileURLWithPath: #filePath)
        let sharedURL = testFileURL
            .deletingLastPathComponent() // Tests
            .deletingLastPathComponent() // ios
            .deletingLastPathComponent() // IM
            .appendingPathComponent("shared/message-reference-vectors.json")
        let data = try Data(contentsOf: sharedURL)
        let file = try JSONDecoder().decode(VectorFile.self, from: data)
        let origin = try XCTUnwrap(URL(string: file.origin))
        XCTAssertEqual(file.placeholderToken, MessageReferenceParser.placeholderToken)
        XCTAssertGreaterThanOrEqual(file.cases.count, 10)

        for testCase in file.cases {
            let extracted = MessageReferenceParser.extract(
                from: testCase.text,
                origin: origin,
                maxCards: file.maxCardsPerMessage
            )
            let expectedRefs = testCase.references.map {
                MessageReferenceParser.ExtractedReference(
                    conversationID: $0.conversation_id,
                    messageID: $0.message_id,
                    threadRootMessageID: $0.thread_root_message_id,
                    canonicalURL: $0.canonical_url,
                    standalone: $0.standalone
                )
            }
            XCTAssertEqual(extracted.references, expectedRefs, "Reference extraction mismatch for \(testCase.name)")
            XCTAssertEqual(extracted.foldedLines, testCase.foldedLines, "Folded lines mismatch for \(testCase.name)")
            XCTAssertEqual(
                MessageReferenceParser.sanitizePreviewLinks(testCase.text, origin: origin),
                testCase.previewSanitized,
                "Preview sanitization mismatch for \(testCase.name)"
            )
        }
    }

    func testShareEligibilityAndWritableTargetPredicates() {
        let normal = ChatMessage(
            id: "m1",
            conversation_id: "c1",
            sender: ActorRef(type: "user", id: "u1", display_name: "Alice"),
            sender_user_id: "u1",
            sender_type: "user",
            content: "",
            attachments: [ChatAttachment(url: "/im/v1/conversations/c1/images/i1", content_type: "image/png", file_name: "a.png")],
            delivery_status: "completed",
            created_at: "2026-12-14T08:00:00Z"
        )
        XCTAssertTrue(normal.canShare)

        var systemMsg = normal
        systemMsg.sender_type = "system"
        XCTAssertFalse(systemMsg.canShare)

        var noticeMsg = normal
        noticeMsg.system_notice = .object(["kind": .string("task_graph")])
        XCTAssertFalse(noticeMsg.canShare)

        var failedMsg = normal
        failedMsg.delivery_status = "failed"
        XCTAssertFalse(failedMsg.canShare)

        let writableGroup = Conversation(
            id: "c_pub",
            title: "Product",
            participants: [],
            participant_ids: [],
            type: "group",
            owner_id: "o1",
            creator_id: "u1",
            is_pinned: false,
            is_muted: false,
            unread_count: 0,
            created_at: "2026-12-14T08:00:00Z",
            visibility: "public",
            is_member: true,
            can_write: true
        )
        XCTAssertTrue(writableGroup.isForwardWritable)
        XCTAssertFalse(writableGroup.isNonPublicSource)

        var privateDM = writableGroup
        privateDM.type = "direct"
        privateDM.visibility = "private"
        XCTAssertTrue(privateDM.isNonPublicSource)

        var readOnly = writableGroup
        readOnly.can_write = false
        XCTAssertFalse(readOnly.isForwardWritable)

        var external = writableGroup
        external.external_source = "wechat"
        XCTAssertFalse(external.isForwardWritable)
    }

    func testSplitFoldedContentAndPlainPreviewLocalization() {
        let origin = URL(string: "https://im.nanoim.win")!
        let url = MessageReferenceParser.canonicalURLString(
            origin: origin,
            conversationID: "c_pub",
            messageID: "m_1",
            threadRootMessageID: "t_root"
        )
        XCTAssertEqual(url, "https://im.nanoim.win/chat/c_pub?thread=t_root&message_id=m_1")

        let content = MessageReferenceParser.forwardContent(canonicalURL: url, note: "请看这条结论")
        let extracted = MessageReferenceParser.extract(from: content, origin: origin)
        XCTAssertEqual(MessageReferenceParser.splitFoldedContent(content, foldedLines: extracted.foldedLines), "请看这条结论")

        let linkOnly = MessageReferenceParser.forwardContent(canonicalURL: url, note: "   ")
        let extractedOnly = MessageReferenceParser.extract(from: linkOnly, origin: origin)
        XCTAssertEqual(MessageReferenceParser.splitFoldedContent(linkOnly, foldedLines: extractedOnly.foldedLines), "")

        let preview = ChatText.plainPreview("看下这个 [message-link]", participants: [])
        XCTAssertFalse(preview.contains("[message-link]"))
        XCTAssertTrue(preview.contains("[消息链接]") || preview.contains("[Message link]"))

        let rawURLPreview = MessageReferenceParser.formatPreviewText("看下这个 \(url)", origin: origin)
        XCTAssertFalse(rawURLPreview.contains("https://im.nanoim.win/chat/"))
        XCTAssertTrue(rawURLPreview.contains("[消息链接]") || rawURLPreview.contains("[Message link]"))
    }
}
