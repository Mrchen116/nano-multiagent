import XCTest
@testable import NanoIM

final class DefaultEmojiTests: XCTestCase {
    func testBundledCatalogHasCanonical36InlineEmojisAnd12CrewdenBuddiesStickers() {
        let catalog = DefaultEmojiCatalog.shared
        XCTAssertEqual(catalog.inlineEmojis.count, 36)
        XCTAssertEqual(catalog.stickers.count, 12)
        XCTAssertEqual(catalog.inlineByID["smile"]?.token_zh, "[微笑]")
        XCTAssertEqual(catalog.inlineByID["smile"]?.shortcode, ":smile:")
        XCTAssertEqual(catalog.inlineByID["doge"]?.token_zh, "[狗头]")
        XCTAssertEqual(catalog.stickerByID["slacking"]?.pack_id, DefaultEmojiCatalog.defaultStickerPackID)
        XCTAssertEqual(catalog.stickerByID["slacking"]?.label_zh, "摸鱼中")
        XCTAssertEqual(catalog.stickerByID["slacking"]?.label_en, "Taking five")
    }

    func testParserCrossLanguageTokensAndEdgeExclusions() {
        let catalog = DefaultEmojiCatalog.shared
        let segments = catalog.parseInlineEmojiSegments(
            "行吧 [狗头] :smile: `[微笑]` ```[大笑]``` [微笑](https://example.com) https://example.com/:smile: [OK] [TODO]"
        )
        let emojiIDs: [String] = segments.compactMap { segment in
            if case .emoji(_, let emoji) = segment { return emoji.id }
            return nil
        }
        XCTAssertEqual(emojiIDs, ["doge", "smile"])

        // Standalone 1..3 enlargement rule
        XCTAssertTrue(catalog.isStandaloneInlineEmojiMessage("[微笑]"))
        XCTAssertTrue(catalog.isStandaloneInlineEmojiMessage("[微笑] :doge: [撒花]"))
        XCTAssertFalse(catalog.isStandaloneInlineEmojiMessage("[微笑][狗头][撒花][点赞]"))
        XCTAssertFalse(catalog.isStandaloneInlineEmojiMessage("hello [微笑]"))
    }

    func testAtomicEmojiBackspaceRangeDetection() {
        let catalog = DefaultEmojiCatalog.shared
        let text = "收到 [微笑]"
        let ns = text as NSString
        // Single-char backspace on trailing `]`
        let deleteRange = NSRange(location: ns.length - 1, length: 1)
        let matched = catalog.findAtomicEmojiRangeBeforeCaret(in: text, deleteRange: deleteRange)
        XCTAssertEqual(matched, NSRange(location: 3, length: 4))

        // Non-emoji engineering bracket `[OK]` must NOT trigger atomic emoji delete
        let okText = "状态 [OK]"
        let okNS = okText as NSString
        XCTAssertNil(catalog.findAtomicEmojiRangeBeforeCaret(in: okText, deleteRange: NSRange(location: okNS.length - 1, length: 1)))
    }

    func testLocalizedPreviewsForStickersAndInlineEmojis() {
        let catalog = DefaultEmojiCatalog.shared
        let sticker = MessageSticker(pack_id: DefaultEmojiCatalog.defaultStickerPackID, sticker_id: "slacking")
        XCTAssertEqual(catalog.formatStickerPreview(sticker, isChinese: true), "[贴纸: 摸鱼中]")
        XCTAssertEqual(catalog.formatStickerPreview(sticker, isChinese: false), "[Sticker: Taking five]")

        XCTAssertEqual(catalog.localizeInlineEmojiPreview("太棒了 :celebrate:", isChinese: true), "太棒了 [撒花]")
        XCTAssertEqual(catalog.localizeInlineEmojiPreview("Nice [撒花]", isChinese: false), "Nice [Celebrate]")
    }

    func testChatRepositoryPersistsConversationLastMessageStickerAndPendingSendSticker() async throws {
        let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent("nano-emoji-repo-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let partition = ChatPartition(origin: URL(string: "https://im.example.test")!, userID: "u1")
        let repo = try ChatRepository.open(
            partition,
            location: .directory(tempDir.appendingPathComponent("db", isDirectory: true)),
            legacyAttemptRoot: tempDir.appendingPathComponent("legacy", isDirectory: true)
        )
        let writeCtx = try await repo.writeContext()

        let sticker = MessageSticker(pack_id: DefaultEmojiCatalog.defaultStickerPackID, sticker_id: "got_it")
        let conv = Conversation(
            id: "c1",
            title: "Team",
            participants: [ActorRef(type: "user", id: "u1", display_name: "Alice", user_id: "u1")],
            participant_ids: ["u1"],
            type: "group",
            direct_kind: nil,
            owner_id: "o1",
            creator_id: "u1",
            is_pinned: false,
            is_muted: false,
            unread_count: 0,
            last_message_preview: "[贴纸: 收到！]",
            last_message_sender_name: "Alice",
            last_message_sticker: sticker,
            last_message_card: nil,
            last_message_system_notice: nil,
            last_message_at: "2026-12-18T00:00:00Z",
            created_at: "2026-12-18T00:00:00Z"
        )
        _ = try await repo.applyConversationList([conv], write: writeCtx)
        let loadedConvs = try await repo.conversations()
        XCTAssertEqual(loadedConvs.first?.last_message_sticker, sticker)

        let pendingDraft = PendingSend(
            key: "sticker-key-1",
            content: "",
            sticker: sticker,
            attachments: [],
            requestBody: Data("{}".utf8),
            reply: nil,
            threadRootMessageID: nil,
            createdAt: "2026-12-18T00:00:01Z"
        )
        try await repo.upsertPending(SendAttempt(conversationID: "c1", sourceMessageID: nil, draft: pendingDraft), write: writeCtx)
        let pending = try await repo.pendingAttempts()
        XCTAssertEqual(pending.first?.draft.sticker, sticker)
    }
}
