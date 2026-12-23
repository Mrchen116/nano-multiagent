import XCTest
@testable import NanoIM

final class UnnamedGroupTitleTests: XCTestCase {
    private struct VectorFile: Decodable {
        let cases: [VectorCase]
    }

    private struct VectorCase: Decodable {
        let id: String
        let creator_id: String?
        let fallback: String?
        let members: [UnnamedGroupTitleMember]
        let expected: String
    }

    func testMatchesSharedGoldenVectors() throws {
        let url = try XCTUnwrap(
            Bundle(for: Self.self).url(forResource: "group-title-vectors", withExtension: "json"),
            "Expected group-title-vectors.json symlink in NanoIMTests bundle"
        )
        let decoded = try JSONDecoder().decode(VectorFile.self, from: Data(contentsOf: url))
        XCTAssertGreaterThanOrEqual(decoded.cases.count, 8)
        for tc in decoded.cases {
            let actual = UnnamedGroupTitle.format(
                members: tc.members,
                creatorID: tc.creator_id,
                fallback: tc.fallback ?? UnnamedGroupTitle.defaultFallback
            )
            XCTAssertEqual(actual, tc.expected, "Vector case failed: \(tc.id)")
        }
    }

    func testPreviewIncludesCreatorAndTruncatesAtFourMembers() {
        XCTAssertNil(UnnamedGroupTitle.preview(creatorName: "张三", selectedNames: []))
        XCTAssertEqual(UnnamedGroupTitle.preview(creatorName: "张三", selectedNames: ["李四"]), "张三、李四")
        XCTAssertEqual(UnnamedGroupTitle.preview(creatorName: "张三", selectedNames: ["李四", "王五"]), "张三、李四、王五")
        XCTAssertEqual(UnnamedGroupTitle.preview(creatorName: "张三", selectedNames: ["李四", "王五", "赵六"]), "张三、李四、王五等")
    }

    func testRequestTitleOmitsBlankGroupTitleAndPreservesCustomAndDirectTitles() {
        XCTAssertNil(UnnamedGroupTitle.requestTitle(rawTitle: "", isGroup: true, directFallback: "李四"))
        XCTAssertNil(UnnamedGroupTitle.requestTitle(rawTitle: "   \n\t ", isGroup: true, directFallback: "李四"))
        XCTAssertEqual(UnnamedGroupTitle.requestTitle(rawTitle: "  需求评审群  ", isGroup: true, directFallback: "李四"), "需求评审群")
        XCTAssertEqual(UnnamedGroupTitle.requestTitle(rawTitle: "", isGroup: false, directFallback: "李四"), "李四")
    }

    func testCreateConversationNativeContractAllowsOmittedGroupTitle() throws {
        struct CreateGroupBody: Encodable, IMHTTPBody {
            static let imRequests: Set<IMNativeOperation> = [.chatCreateConversation]
            let title: String?
            let type: String
            let participants: [ActorRef]
            let visibility: String?
        }

        let payload = try JSONEncoder().encode(CreateGroupBody(
            title: nil,
            type: "group",
            participants: [ActorRef(type: "user", id: "u1"), ActorRef(type: "user", id: "u2")],
            visibility: "public"
        ))
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: payload) as? [String: Any])
        XCTAssertNil(object["title"], "Omitted group title must not serialize a title key")

        var req = URLRequest(url: URL(string: "http://fixture.invalid/im/v1/conversations")!)
        req.httpMethod = "POST"
        try IMHTTPRoute.encode(.json(payload), into: &req, operations: [.chatCreateConversation])
    }
}

extension ChatLocalFirstTests {
    func testConversationUpdatedPatchesListInspectedAndInvalidatesMessagePreviews() async throws {
        let (store, _) = try await seededStore(conversations: ["g1", "g2"], messages: 0)
        var inspected = try conversation("g1")
        inspected.title = "张三、李四、王五"
        store.inbox.inspectedConversation = inspected

        let preview1 = MessagePreviewItem(
            conversation_id: "g1", message_id: "m1", status: "available",
            conversation_title: "张三、李四、王五", conversation_type: "group",
            thread_root_message_id: nil,
            sender: ActorRef(type: "user", id: "u1", display_name: "张三"),
            content_excerpt: "hello", sticker: nil, created_at: "2026-12-20T00:00:00Z",
            attachments: nil, is_interactive: false
        )
        let preview2 = MessagePreviewItem(
            conversation_id: "g2", message_id: "m2", status: "available",
            conversation_title: "其他群", conversation_type: "group",
            thread_root_message_id: nil,
            sender: ActorRef(type: "user", id: "u2", display_name: "李四"),
            content_excerpt: "other", sticker: nil, created_at: "2026-12-20T00:00:00Z",
            attachments: nil, is_interactive: false
        )
        store.previews.messagePreviews["g1\0m1"] = ChatMessagePreviewCache.CachedMessagePreview(item: preview1, fetchedAt: Date())
        store.previews.messagePreviews["g2\0m2"] = ChatMessagePreviewCache.CachedMessagePreview(item: preview2, fetchedAt: Date())

        let frame = #"{"op":"event","event_type":"conversation.updated","data":{"conversation_id":"g1","title":"张三、李小明、王五"}}"#
        await store.consume(try JSONDecoder().decode(UserEvent.self, from: Data(frame.utf8)))

        XCTAssertEqual(store.inbox.conversations.first { $0.id == "g1" }?.title, "张三、李小明、王五")
        XCTAssertEqual(store.inbox.inspectedConversation?.title, "张三、李小明、王五")
        XCTAssertNil(store.previews.cachedMessagePreview(conversationID: "g1", messageID: "m1"), "Updated group must invalidate cached previews for that conversation")
        XCTAssertNotNil(store.previews.cachedMessagePreview(conversationID: "g2", messageID: "m2"), "Other conversations' cached previews must remain intact")
        store.resetProjection()
        try await store.repository?.close()
    }
}
