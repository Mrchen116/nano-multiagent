import UIKit
import XCTest
@testable import NanoIM

final class DefaultEmojiTests: XCTestCase {
    func testBundledCatalogHasCanonical64InlineEmojisAnd24CrewdenBuddiesStickers() {
        let catalog = DefaultEmojiCatalog.shared
        XCTAssertEqual(catalog.inlineEmojis.count, 64)
        XCTAssertEqual(catalog.stickers.count, 24)
        XCTAssertEqual(catalog.inlineByID["smile"]?.token_zh, "[微笑]")
        XCTAssertEqual(catalog.inlineByID["smile"]?.shortcode, ":smile:")
        XCTAssertEqual(catalog.inlineByID["doge"]?.token_zh, "[狗头]")
        XCTAssertEqual(catalog.inlineByID["watermelon"]?.token_zh, "[吃瓜]")
        XCTAssertEqual(catalog.inlineByID["cheers"]?.shortcode, ":cheers:")
        XCTAssertEqual(catalog.stickerByID["slacking"]?.pack_id, DefaultEmojiCatalog.defaultStickerPackID)
        XCTAssertEqual(catalog.stickerByID["slacking"]?.label_zh, "摸鱼中")
        XCTAssertEqual(catalog.stickerByID["slacking"]?.label_en, "Taking five")
        XCTAssertEqual(catalog.stickerByID["overtime"]?.label_zh, "加班中")
        XCTAssertEqual(catalog.stickerByID["pro_respect"]?.label_en, "Total pro!")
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

    @MainActor
    func testComposerInlineEmojiWYSIWYGAttachmentsSerializationAndHydration() {
        let taskURL = URL(string: "https://im.example.com/tasks/tg_1?scope=n1&node=n1")!
        let appended = ComposerTaskLink.append(
            to: "你好 ",
            existingLinks: [],
            payload: TaskReferencePayload(title: "复核发布", url: taskURL)
        )
        let inserted = ComposerInlineEmoji.insert(
            emojiID: "smile",
            token: "[微笑]",
            into: appended.text,
            replacing: NSRange(location: 3, length: 0),
            taskLinks: appended.links,
            emojis: []
        )
        XCTAssertEqual(inserted.emojis, [DraftEmoji(id: "smile", token: "[微笑]", start: 3)])
        XCTAssertEqual(inserted.selection, NSRange(location: 4, length: 0))

        // Attributed string attaches InlineEmojiTextAttachment on the emoji slot while preserving the task link
        let font = UIFont.preferredFont(forTextStyle: .body)
        let base = ComposerTaskLink.attributedString(
            for: inserted.text,
            links: inserted.links,
            font: font,
            inkColor: .label,
            linkColor: .tintColor
        )
        let mutable = NSMutableAttributedString(attributedString: base)
        ComposerInlineEmoji.applyAttachments(
            to: mutable,
            text: inserted.text,
            emojis: inserted.emojis,
            taskLinks: inserted.links,
            font: font
        )
        let attachment = mutable.attribute(.attachment, at: 3, effectiveRange: nil) as? InlineEmojiTextAttachment
        XCTAssertEqual(attachment?.emojiID, "smile")
        XCTAssertEqual(attachment?.token, "[微笑]")

        // Wire serialization restores `[微笑]` and shifts task link offsets cleanly
        let serialized = ComposerInlineEmoji.serializeForWire(inserted.text, links: inserted.links, emojis: inserted.emojis)
        XCTAssertTrue(serialized.text.hasPrefix("你好 [微笑]"))
        XCTAssertEqual(serialized.links.count, 1)
        let md = ComposerTaskLink.markdownStorageText(serialized.text, links: serialized.links)
        XCTAssertTrue(md.contains("[微笑]"))
        XCTAssertTrue(md.contains("[复核发布](https://im.example.com/tasks/tg_1?scope=n1&node=n1)"))

        // Clipboard selection text exports canonical token rather than `\u{FFFC}`
        let copied = ComposerInlineEmoji.selectionClipboardText(
            in: inserted.text,
            range: NSRange(location: 0, length: 4),
            emojis: inserted.emojis,
            taskLinks: inserted.links
        )
        XCTAssertEqual(copied, "你好 [微笑]")

        // Hydration restores visual emoji atoms while skipping inline code spans
        let hydrated = ComposerInlineEmoji.hydrate(text: "太棒了 [撒花] 代码 `[微笑]`")
        XCTAssertEqual(hydrated.emojis.count, 1)
        XCTAssertEqual(hydrated.emojis.first?.id, "celebrate")
        XCTAssertEqual(
            ComposerInlineEmoji.plainText(hydrated.text, emojis: hydrated.emojis),
            "太棒了 [撒花] 代码 `[微笑]`"
        )
    }

    func testComposerInlineEmojiReconcileGuardsStaleCursorAndPreservesLeadingMatches() {
        let ph = ComposerInlineEmoji.placeholder
        let leadingEmoji = DraftEmoji(id: "smile", token: "[微笑]", start: 0)

        // Multi-char growth (delta >= 2): IME pinyin apostrophe growth after emoji with cursor at composition start.
        let growthPrev = "\(ph) a"
        let growthNext = "\(ph) a'g'j"
        let afterPinyinGrowth = ComposerInlineEmoji.reconcile(
            previousText: growthPrev,
            nextText: growthNext,
            emojis: [leadingEmoji],
            nextCursor: 2
        )
        XCTAssertEqual(afterPinyinGrowth, [leadingEmoji])

        // Multi-char growth (delta >= 2): IME candidate commit growth with cursor at composition start.
        let afterCommitGrowth = ComposerInlineEmoji.reconcile(
            previousText: growthPrev,
            nextText: "\(ph) 定位一下",
            emojis: [leadingEmoji],
            nextCursor: 2
        )
        XCTAssertEqual(afterCommitGrowth, [leadingEmoji])

        // Multi-char shrink (delta <= -2): IME candidate commit shrinking pinyin with stale cursor before emoji end.
        let midEmoji = DraftEmoji(id: "smile", token: "[微笑]", start: 2)
        let afterCommitShrink = ComposerInlineEmoji.reconcile(
            previousText: "好的\(ph) a'g'j",
            nextText: "好的\(ph) 定位",
            emojis: [midEmoji],
            nextCursor: 2
        )
        XCTAssertEqual(afterCommitShrink, [midEmoji])

        // Multi-char shrink (delta <= -2): composition rollback with stale cursor at 0.
        let afterRollbackShrink = ComposerInlineEmoji.reconcile(
            previousText: growthNext,
            nextText: growthPrev,
            emojis: [leadingEmoji],
            nextCursor: 0
        )
        XCTAssertEqual(afterRollbackShrink, [leadingEmoji])

        // Leading duplicate placeholder insertion (delta > 0) with valid tail consistency shifts emoji forward.
        let afterLeadingInsert = ComposerInlineEmoji.reconcile(
            previousText: "\(ph)hi",
            nextText: "\(ph) \(ph)hi",
            emojis: [leadingEmoji],
            nextCursor: 2
        )
        XCTAssertEqual(afterLeadingInsert, [DraftEmoji(id: "smile", token: "[微笑]", start: 2)])

        // Leading duplicate placeholder deletion (delta < 0) with valid tail consistency shifts emoji backward.
        let shiftedEmoji = DraftEmoji(id: "smile", token: "[微笑]", start: 1)
        let afterLeadingDelete = ComposerInlineEmoji.reconcile(
            previousText: "\(ph)\(ph)hi",
            nextText: "\(ph)hi",
            emojis: [shiftedEmoji],
            nextCursor: 0
        )
        XCTAssertEqual(afterLeadingDelete, [leadingEmoji])
    }

    @MainActor
    func testCoordinatorPassesNonCollapsedSelectionEndToEmojiReconcile() {
        let ph = ComposerInlineEmoji.placeholder
        let initialEmoji = DraftEmoji(id: "smile", token: "[微笑]", start: 1)

        var liveText = "先\(ph)"
        var liveLinks: [DraftTaskLink] = []
        var liveEmojis = [initialEmoji]
        var selection = NSRange(location: 1, length: 0)
        var editing = true
        var composing = false

        let composer = ComposerTextView(
            text: .init(get: { liveText }, set: { liveText = $0 }),
            taskLinks: .init(get: { liveLinks }, set: { liveLinks = $0 }),
            emojis: .init(get: { liveEmojis }, set: { liveEmojis = $0 }),
            selection: .init(get: { selection }, set: { selection = $0 }),
            editing: .init(get: { editing }, set: { editing = $0 }),
            composing: .init(get: { composing }, set: { composing = $0 }),
            enabled: true,
            onUpdateRichDraft: { text, links, emojis in
                liveText = text
                liveLinks = links
                liveEmojis = emojis
            }
        )
        let coordinator = composer.makeCoordinator()
        let textView = ComposerTextView.PasteTextView(frame: CGRect(x: 0, y: 0, width: 320, height: 80))
        textView.delegate = coordinator
        coordinator.syncFromSwiftUI(textView, text: liveText, links: liveLinks, emojis: liveEmojis, force: true)

        // Insert "\(ph) " right before the tracked emoji while leaving the inserted range selected:
        // selectedRange.location == 1, NSMaxRange == 3. Using location leaves emoji at 1; NSMaxRange shifts it to 3.
        textView.text = "先\(ph) \(ph)"
        textView.selectedRange = NSRange(location: 1, length: 2)
        coordinator.textViewDidChange(textView)

        XCTAssertEqual(liveText, "先\(ph) \(ph)")
        XCTAssertEqual(liveEmojis, [DraftEmoji(id: "smile", token: "[微笑]", start: 3)])
    }
}
