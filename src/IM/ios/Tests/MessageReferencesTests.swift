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
        let sharedURL = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "message-reference-vectors", withExtension: "json"))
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
        XCTAssertTrue(writableGroup.isTaskWritable)
        var observer = writableGroup
        observer.is_observer = true
        XCTAssertFalse(observer.isTaskWritable)
        XCTAssertFalse(observer.isForwardWritable)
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

    func testForwardSheetClearsHiddenSelectionOnSearchFilterAndSummarizesBatchAnnotations() {
        let origin = URL(string: "https://im.nanoim.win")!
        let groupA = Conversation(
            id: "c_alpha",
            title: "研发群 Alpha",
            participants: [ActorRef(type: "user", id: "u2", display_name: "Bob")],
            participant_ids: ["u1", "u2"],
            type: "group",
            owner_id: "u1",
            creator_id: "u1",
            is_pinned: false,
            is_muted: false,
            unread_count: 0,
            last_message_at: "2026-12-14T09:00:00Z",
            created_at: "2026-12-14T08:00:00Z",
            visibility: "public",
            is_member: true,
            can_write: true
        )
        var groupB = groupA
        groupB.id = "c_beta"
        groupB.title = "产品群 Beta"
        groupB.participants = [ActorRef(type: "user", id: "u3", display_name: "Carol")]
        groupB.participant_ids = ["u1", "u3"]

        var readOnlyC = groupA
        readOnlyC.id = "c_readonly"
        readOnlyC.title = "公告群"
        readOnlyC.can_write = false

        let all = [groupA, groupB, readOnlyC]

        // Initial state: user selects Group A ("c_alpha").
        var selectedID: String? = "c_alpha"
        let initialVisible = ForwardMessageSheet.writableConversations(from: all, search: "", viewerUserID: "u1")
        XCTAssertEqual(initialVisible.map(\.id), ["c_alpha", "c_beta"])
        selectedID = ForwardMessageSheet.reconciledSelectionID(selectedID, visibleConversations: initialVisible)
        XCTAssertEqual(selectedID, "c_alpha")

        // Searching "Alpha" keeps Group A visible and preserves selection.
        let alphaVisible = ForwardMessageSheet.writableConversations(from: all, search: "Alpha", viewerUserID: "u1")
        XCTAssertEqual(alphaVisible.map(\.id), ["c_alpha"])
        selectedID = ForwardMessageSheet.reconciledSelectionID(selectedID, visibleConversations: alphaVisible)
        XCTAssertEqual(selectedID, "c_alpha")

        // Searching "Beta" hides Group A from the filtered list -> selection MUST clear to nil so user cannot blind-send to Group A!
        let betaVisible = ForwardMessageSheet.writableConversations(from: all, search: "Beta", viewerUserID: "u1")
        XCTAssertEqual(betaVisible.map(\.id), ["c_beta"])
        selectedID = ForwardMessageSheet.reconciledSelectionID(selectedID, visibleConversations: betaVisible)
        XCTAssertNil(selectedID)

        // Empty-body atomic batch annotation message produces a readable non-empty forward sourceExcerpt and reply summary (#15-iOS).
        let batchMessage = ChatMessage(
            id: "m_batch",
            conversation_id: "c_alpha",
            sender: ActorRef(type: "user", id: "u2", display_name: "Bob"),
            sender_user_id: "u2",
            sender_type: "user",
            content: "",
            attachments: [],
            delivery_status: "completed",
            created_at: "2026-12-14T10:00:00Z",
            attachment_annotations: [
                ChatAttachmentAnnotationBatchItem(
                    attachment_message_id: "m_root",
                    attachment_url: "/im/v1/uploads/spec",
                    file_name: "ios-client.md",
                    content_type: "text/markdown",
                    anchor: .object(["kind": .string("line"), "quote": .string("ForwardMessageSheet")]),
                    comment: "搜索词过滤掉已选会话时必须自动清空选择并禁用发送按钮"
                ),
                ChatAttachmentAnnotationBatchItem(
                    attachment_message_id: "m_root",
                    attachment_url: "/im/v1/uploads/design",
                    file_name: "design.md",
                    content_type: "text/markdown",
                    anchor: nil,
                    comment: "转发源消息预览也应回退展示批量批注可读摘要"
                ),
            ]
        )
        let forwardExcerpt = ForwardMessageSheet.sourceExcerpt(for: batchMessage, in: groupA, origin: origin)
        XCTAssertFalse(forwardExcerpt.isEmpty)
        XCTAssertTrue(forwardExcerpt.contains("re: ios-client.md +1 (2)"))
        XCTAssertTrue(forwardExcerpt.contains("搜索词过滤掉已选会话"))
        XCTAssertLessThanOrEqual(forwardExcerpt.count, 120)

        let reply = batchMessage.availableReply
        XCTAssertNotNil(reply)
        XCTAssertTrue(reply?.content.contains("re: ios-client.md +1 (2)") == true)
        XCTAssertLessThanOrEqual(reply?.content.count ?? 0, 180)
        XCTAssertEqual(reply?.preview(participants: groupA.participants), reply?.content)
    }
}
