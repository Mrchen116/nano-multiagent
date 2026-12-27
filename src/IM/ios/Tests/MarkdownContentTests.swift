import XCTest
import Markdown
import SwiftUI
@testable import NanoIM

final class MarkdownContentTests: XCTestCase {
    @MainActor
    func testChatTextFitsShortMessagesAndWrapsLongOnes() {
        let client = IMClient(baseURL: URL(string: "https://im.example.test")!)
        let proposal = CGSize(width: 260, height: 800)
        func measure(_ text: String) -> CGSize {
            UIHostingController(rootView: MarkdownView(text: text, client: client, fillsWidth: false))
                .sizeThatFits(in: proposal)
        }
        let short = measure("Hi")
        let paragraph = measure(String(repeating: "一起看看这个任务。", count: 8))
        XCTAssertLessThan(short.width, proposal.width / 4)
        XCTAssertGreaterThan(paragraph.width, short.width)
        XCTAssertLessThanOrEqual(paragraph.width, proposal.width)
        XCTAssertGreaterThan(paragraph.height, short.height)
    }

    func testProtectedAttachmentLinksUseNativeDownloadWhileExternalLinksRemainText() throws {
        let base = URL(string: "https://im.example.com")!
        let path = "/im/v1/conversations/chat/attachments/file"
        let paragraph = try XCTUnwrap(Array(Document(parsing: "Before [report.md](\(path)) after").children).first)
        let pieces = MarkdownContent.pieces(paragraph, baseURL: base)
        XCTAssertEqual(pieces.count, 3)
        if case .attachment(let attachment) = pieces[1] {
            XCTAssertEqual(attachment.url, "https://im.example.com\(path)")
            XCTAssertEqual(attachment.file_name, "report.md")
        } else { XCTFail("Protected resources must use the authenticated native attachment view") }
        for destination in ["https://other.example.com\(path)", "https://im.example.com/docs"] {
            let external = try XCTUnwrap(Array(Document(parsing: "[Link](\(destination))").children).first)
            let pieces = MarkdownContent.pieces(external, baseURL: base)
            XCTAssertEqual(pieces.count, 1)
            if case .text(let text) = pieces[0] { XCTAssertEqual(text.runs.first?.link?.absoluteString, destination) }
            else { XCTFail("Ordinary links must keep their normal URL handling") }
        }
    }
    func testTextAndLinkedImagesKeepTheirReadingOrderAndFormatting() throws {
        let paragraph = try XCTUnwrap(Array(Document(parsing: "**before** ![one](https://example.com/one.png) between [![two](https://example.com/two.png)](https://example.com) after").children).first)
        let pieces = MarkdownContent.pieces(paragraph, baseURL: URL(string: "https://im.example.com")!)
        let order = pieces.map { piece -> String in
            switch piece {
            case .text(let text): return String(text.characters)
            case .image(let source, _): return source
            case .attachment(let attachment): return attachment.url
            }
        }
        XCTAssertEqual(order, ["before ", "https://example.com/one.png", " between ", "https://example.com/two.png", " after"])
        if case .text(let text) = pieces.first { XCTAssertTrue(text.runs.first?.inlinePresentationIntent?.contains(.stronglyEmphasized) == true) }
    }
    func testMessageCopyUsesReadableTextListsLinksAndExactCodeInterior() {
        let markdown = """
        Intro **bold**

        - Alpha
        - Beta
          - Nested

        3. Third
        4. Fourth

        | Name | Value |
        | --- | --- |
        | Count | 2 |

        ```python
        if ready:

          run()
        ```

        [Docs](https://example.com/docs)
        """
        XCTAssertEqual(MarkdownContent.copy(markdown), "Intro bold\n\n- Alpha\n- Beta\n  - Nested\n\n3. Third\n4. Fourth\n\nName\tValue\nCount\t2\n\nif ready:\n\n  run()\n\nDocs (https://example.com/docs)")
    }

    func testCodeBlockDisplayStripsTrailingNewlineAndFallsBackEmptyLanguage() {
        XCTAssertEqual(MarkdownContent.codeText("let x = 1\n"), "let x = 1")
        XCTAssertEqual(MarkdownContent.codeText("line1\nline2\n"), "line1\nline2")
        XCTAssertFalse(MarkdownContent.codeLanguage("").isEmpty)
        XCTAssertFalse(MarkdownContent.codeLanguage("   ").isEmpty)
        XCTAssertEqual(MarkdownContent.codeLanguage("swift"), "swift")
    }

    func testHeadingAndTableCellPiecesPreserveImagesAndProtectedAttachments() throws {
        let base = URL(string: "https://im.example.com")!
        let path = "/im/v1/conversations/c1/attachments/a1"
        let doc = Document(parsing: "## ![badge](https://example.com/b.png) [file.pdf](\(path))\n\n| Col |\n| --- |\n| ![pic](https://example.com/p.png) |")
        let children = Array(doc.children)
        let headingPieces = MarkdownContent.pieces(try XCTUnwrap(children.first), baseURL: base)
        XCTAssertTrue(headingPieces.contains { if case .image(let src, _) = $0 { return src == "https://example.com/b.png" }; return false })
        XCTAssertTrue(headingPieces.contains { if case .attachment(let att) = $0 { return att.url == "https://im.example.com\(path)" }; return false })
        let table = try XCTUnwrap(children.last as? Markdown.Table)
        let bodyCell = try XCTUnwrap(Array(table.body.rows).first.flatMap { Array($0.cells).first })
        let cellPieces = MarkdownContent.pieces(bodyCell, baseURL: base)
        XCTAssertTrue(cellPieces.contains { if case .image(let src, _) = $0 { return src == "https://example.com/p.png" }; return false })
    }

    func testBareInAppURLsAfterChinesePunctuationUseFriendlyLabelsAndKeepOriginalLinks() throws {
        let base = URL(string: "https://im.nanoim.win")!
        let directory = InAppLinkDirectory(
            conversationTitles: ["c_a3lezz": "家庭健康群"],
            agentNames: ["family-health-assistant": "家庭健康助手"]
        )
        let raw = "聊天：https://im.nanoim.win/chat/c_a3lezz\n设置：https://im.nanoim.win/settings/agents/family-health-assistant。"
        let paragraph = try XCTUnwrap(Array(Document(parsing: raw).children).first)
        let pieces = MarkdownContent.pieces(paragraph, baseURL: base, directory: directory, locale: "zh")
        XCTAssertEqual(pieces.count, 1)
        guard case .text(let attr) = pieces[0] else {
            return XCTFail("Expected single coalesced text piece")
        }
        XCTAssertEqual(String(attr.characters), "聊天：家庭健康群\n设置：家庭健康助手 · 设置。")
        let linkedRuns = attr.runs.compactMap { run -> (String, String)? in
            guard let link = run.link else { return nil }
            return (String(attr[run.range].characters), link.absoluteString)
        }
        XCTAssertEqual(linkedRuns.count, 2)
        XCTAssertEqual(linkedRuns[0].0, "家庭健康群")
        XCTAssertEqual(linkedRuns[0].1, "https://im.nanoim.win/chat/c_a3lezz")
        XCTAssertEqual(linkedRuns[1].0, "家庭健康助手 · 设置")
        XCTAssertEqual(linkedRuns[1].1, "https://im.nanoim.win/settings/agents/family-health-assistant")

        // Copy preserves original full URLs verbatim.
        XCTAssertEqual(MarkdownContent.copy(raw), raw)
    }

    func testNamedLinksInlineCodeAndExternalURLsAreNotOverwrittenByFriendlyLabels() throws {
        let base = URL(string: "https://im.nanoim.win")!
        let directory = InAppLinkDirectory(conversationTitles: ["c1": "项目群"])
        let raw = "[原话](https://im.nanoim.win/chat/c1?message_id=m1) `https://im.nanoim.win/chat/c1` https://other.nanoim.win/chat/c1 [https://im.nanoim.win/chat/c1](https://im.nanoim.win/chat/c1)"
        let paragraph = try XCTUnwrap(Array(Document(parsing: raw).children).first)
        let pieces = MarkdownContent.pieces(paragraph, baseURL: base, directory: directory, locale: "zh")
        XCTAssertEqual(pieces.count, 1)
        guard case .text(let attr) = pieces[0] else {
            return XCTFail("Expected single text piece")
        }
        XCTAssertEqual(
            String(attr.characters),
            "原话 https://im.nanoim.win/chat/c1 https://other.nanoim.win/chat/c1 项目群"
        )
        let linkedRuns = attr.runs.compactMap { run -> (String, String)? in
            guard let link = run.link else { return nil }
            return (String(attr[run.range].characters), link.absoluteString)
        }
        XCTAssertEqual(linkedRuns.count, 3)
        XCTAssertEqual(linkedRuns[0].0, "原话")
        XCTAssertEqual(linkedRuns[0].1, "https://im.nanoim.win/chat/c1?message_id=m1")
        XCTAssertEqual(linkedRuns[1].0, "https://other.nanoim.win/chat/c1")
        XCTAssertEqual(linkedRuns[1].1, "https://other.nanoim.win/chat/c1")
        XCTAssertEqual(linkedRuns[2].0, "项目群")
        XCTAssertEqual(linkedRuns[2].1, "https://im.nanoim.win/chat/c1")
    }

    func testBareSameOriginProtectedAttachmentAndImageSplitIntoNativePieces() throws {
        let base = URL(string: "https://im.nanoim.win")!
        let attachmentURL = "https://im.nanoim.win/im/v1/conversations/c1/attachments/a1"
        let imageURL = "https://im.nanoim.win/im/v1/conversations/c1/images/i1"
        let raw = "附件：\(attachmentURL) 图片：\(imageURL)"
        let paragraph = try XCTUnwrap(Array(Document(parsing: raw).children).first)
        let pieces = MarkdownContent.pieces(paragraph, baseURL: base, directory: .init(), locale: "zh")
        XCTAssertEqual(pieces.count, 4)
        if case .text(let prefix) = pieces[0] { XCTAssertEqual(String(prefix.characters), "附件：") }
        else { XCTFail("Expected leading text") }
        if case .attachment(let attachment) = pieces[1] {
            XCTAssertEqual(attachment.url, attachmentURL)
        } else { XCTFail("Bare same-origin attachment URL must split into native AttachmentView") }
        if case .text(let middle) = pieces[2] { XCTAssertEqual(String(middle.characters), " 图片：") }
        else { XCTFail("Expected middle text") }
        if case .image(let source, _) = pieces[3] {
            XCTAssertEqual(source, imageURL)
        } else { XCTFail("Bare same-origin image URL must split into ProtectedImageView") }
    }

    func testNamedCurrentIMTaskLinksRenderInlineTaskTagAndKeepCopyAndOtherLinksClean() throws {
        let base = URL(string: "https://im.nanoim.win")!
        let raw = "查看 [整理发布说明](https://im.nanoim.win/tasks/tg_1?node=n1) 和 [原会话](https://im.nanoim.win/chat/c1) 以及 [Docs](https://example.com)"
        let paragraph = try XCTUnwrap(Array(Document(parsing: raw).children).first)
        let pieces = MarkdownContent.pieces(paragraph, baseURL: base, directory: .init(), locale: "zh")
        XCTAssertEqual(pieces.count, 1)
        guard case .text(let attr) = pieces[0] else {
            return XCTFail("Expected single coalesced text piece")
        }

        let taskRuns = attr.runs.compactMap { run -> (TaskTagRole, String, String?)? in
            guard let role = run[TaskTagRoleAttribute.self] else { return nil }
            return (role, String(attr[run.range].characters), run.link?.absoluteString)
        }
        XCTAssertEqual(taskRuns.count, 3)
        XCTAssertEqual(taskRuns[0].0, .icon)
        XCTAssertEqual(taskRuns[0].2, "https://im.nanoim.win/tasks/tg_1?node=n1")
        XCTAssertEqual(taskRuns[1].0, .prefix)
        XCTAssertEqual(taskRuns[1].1, "任务 · ")
        XCTAssertEqual(taskRuns[1].2, "https://im.nanoim.win/tasks/tg_1?node=n1")
        XCTAssertEqual(taskRuns[2].0, .title)
        XCTAssertEqual(taskRuns[2].1, "整理发布说明")
        XCTAssertEqual(taskRuns[2].2, "https://im.nanoim.win/tasks/tg_1?node=n1")

        // Ordinary non-task links must not acquire task-tag roles.
        let nonTaskLinks = attr.runs.compactMap { run -> String? in
            guard run[TaskTagRoleAttribute.self] == nil, let link = run.link else { return nil }
            return "\(String(attr[run.range].characters))->\(link.absoluteString)"
        }
        XCTAssertEqual(nonTaskLinks, [
            "原会话->https://im.nanoim.win/chat/c1",
            "Docs->https://example.com",
        ])

        // Plain copy walks raw Markdown AST and never leaks visual tag decoration.
        let copied = MarkdownContent.copy(raw)
        XCTAssertTrue(copied.contains("整理发布说明 (https://im.nanoim.win/tasks/tg_1?node=n1)"))
        XCTAssertFalse(copied.contains("任务 ·"))
    }

    @MainActor
    func testTaskTagUITextViewUpdatesLinkTargetsOnSameTitleDifferentURLAndKeepsInlineCodeMonospace() throws {
        let base = URL(string: "https://im.nanoim.win")!
        let p1 = try XCTUnwrap(Array(Document(parsing: "修复 [整理发布说明](https://im.nanoim.win/tasks/tg_1?node=n1) 中的 `MarkdownView.swift`").children).first)
        let p2 = try XCTUnwrap(Array(Document(parsing: "修复 [整理发布说明](https://im.nanoim.win/tasks/tg_2?node=n2) 中的 `MarkdownView.swift`").children).first)

        guard case .text(let attr1) = MarkdownContent.pieces(p1, baseURL: base, directory: .init(), locale: "zh").first,
              case .text(let attr2) = MarkdownContent.pieces(p2, baseURL: base, directory: .init(), locale: "zh").first
        else { return XCTFail("Expected text pieces") }

        let view = TaskTagMarkdownTextView.TaskTagUITextView(frame: CGRect(x: 0, y: 0, width: 320, height: 80))
        let body = UIFont.preferredFont(forTextStyle: .body)
        view.apply(attributed: attr1, baseFont: body)
        XCTAssertEqual(view.linkTargets.first?.url.absoluteString, "https://im.nanoim.win/tasks/tg_1?node=n1")

        // W2: inline code inside a task-tag paragraph must keep monospace font.
        let fullNS = (view.attributedText?.string ?? "") as NSString
        let codeRange = fullNS.range(of: "MarkdownView.swift")
        XCTAssertNotEqual(codeRange.location, NSNotFound)
        let codeFont = view.attributedText?.attribute(.font, at: codeRange.location, effectiveRange: nil) as? UIFont
        XCTAssertEqual(codeFont?.fontDescriptor.symbolicTraits.contains(.traitMonoSpace), true)

        // W1: identical visible characters + run count with a different destination URL must update linkTargets.
        view.apply(attributed: attr2, baseFont: body)
        XCTAssertEqual(view.linkTargets.first?.url.absoluteString, "https://im.nanoim.win/tasks/tg_2?node=n2")
    }

    @MainActor
    func testTaskTagUITextViewEditMenuInjectsQuoteAndThreadActionsAndQuotesSelectedRange() throws {
        let view = TaskTagMarkdownTextView.TaskTagUITextView(frame: CGRect(x: 0, y: 0, width: 320, height: 80))
        let body = UIFont.preferredFont(forTextStyle: .body)
        view.apply(attributed: AttributedString("Please verify TLS certificate rotation before release."), baseFont: body)

        var quotedExcerpt: String?
        var openedThread = false
        view.onQuoteSelection = { quotedExcerpt = $0 }
        view.onOpenThread = { openedThread = true }

        let fullNS = (view.attributedText?.string ?? "") as NSString
        let targetRange = fullNS.range(of: "verify TLS certificate rotation")
        XCTAssertNotEqual(targetRange.location, NSNotFound)

        let copyMenu = UIMenu(title: "", identifier: .standardEdit, options: .displayInline, children: [
            UIAction(title: "Copy") { _ in }
        ])
        let lookupMenu = UIMenu(title: "", identifier: .lookup, options: .displayInline, children: [
            UIAction(title: "Look Up") { _ in }
        ])

        let menu = try XCTUnwrap(view.textView(view, editMenuForTextIn: targetRange, suggestedActions: [copyMenu, lookupMenu]))
        XCTAssertEqual(menu.children.count, 4)

        let quoteAction = try XCTUnwrap(menu.children[0] as? UIAction)
        XCTAssertTrue([L("引用", "Quote"), "引用", "Quote"].contains(quoteAction.title))
        XCTAssertEqual((menu.children[1] as? UIMenu)?.identifier, .standardEdit)
        let threadAction = try XCTUnwrap(menu.children[2] as? UIAction)
        XCTAssertTrue([L("话题", "Thread"), "话题", "Thread"].contains(threadAction.title))

        quoteAction.performWithSender(nil, target: nil)
        XCTAssertEqual(quotedExcerpt, "verify TLS certificate rotation")

        threadAction.performWithSender(nil, target: nil)
        XCTAssertTrue(openedThread)

        // Empty range or missing callback returns nil so system default menu applies.
        XCTAssertNil(view.textView(view, editMenuForTextIn: NSRange(location: 0, length: 0), suggestedActions: [copyMenu]))
        view.onQuoteSelection = nil
        XCTAssertNil(view.textView(view, editMenuForTextIn: targetRange, suggestedActions: [copyMenu]))
    }

    func testChatReplyQuotedTextPreviewAndWirePayload() throws {
        let sender = ActorRef(type: "agent", id: "a1", display_name: "Reviewer")
        let msg = ChatMessage(
            id: "m1",
            conversation_id: "c1",
            sender: sender,
            sender_user_id: "u_a1",
            sender_type: "agent",
            content: "Full original message with lots of extra details.",
            attachments: [],
            delivery_status: "completed",
            created_at: "2026-01-01T00:00:00Z"
        )
        let partialReply = try XCTUnwrap(msg.availableReply(quotedText: "  lots of extra details  "))
        XCTAssertEqual(partialReply.quoted_text, "lots of extra details")
        XCTAssertEqual(partialReply.preview(participants: []), "lots of extra details")

        let client = IMClient(baseURL: URL(string: "http://127.0.0.1:18080")!)
        let draft = PendingSend(content: "Noted!", attachments: [], reply: partialReply)
        let frozen = try client.prepareMessage(draft, userID: "u1")
        let bodyData = try XCTUnwrap(frozen.requestBody)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: bodyData) as? [String: Any])
        XCTAssertEqual(json["reply_to_message_id"] as? String, "m1")
        XCTAssertEqual(json["reply_quoted_text"] as? String, "lots of extra details")
    }

    func testQuotedTextTruncationRespects1200UTF16GraphemeBoundariesAndPreservesSticker() throws {
        // 1199 CJK chars (1199 UTF-16 units) + "😀" (2 UTF-16 units) = 1200 Characters but 1201 UTF-16 units.
        let cjk1199PlusEmoji = String(repeating: "汉", count: 1199) + "😀"
        XCTAssertEqual(cjk1199PlusEmoji.count, 1200)
        XCTAssertEqual(cjk1199PlusEmoji.utf16.count, 1201)

        let expected1199 = String(repeating: "汉", count: 1199)
        let fromSelection = TaskTagMarkdownTextView.TaskTagUITextView.normalizedQuotedSelection(cjk1199PlusEmoji)
        XCTAssertEqual(fromSelection, expected1199)
        XCTAssertLessThanOrEqual(fromSelection.utf16.count, 1200)

        // Exact 1200 UTF-16 units (1198 CJK + "😀") keeps the trailing emoji intact.
        let exact1200 = String(repeating: "汉", count: 1198) + "😀"
        XCTAssertEqual(exact1200.utf16.count, 1200)
        XCTAssertEqual(ChatReply.truncateQuotedText(exact1200), exact1200)

        // Compound ZWJ family emoji ("👨‍👩‍👧‍👦", 11 UTF-16 units) straddling the 1200 boundary is never torn apart,
        // and trailing spaces left before the dropped cluster are trimmed cleanly.
        let zwjBoundary = String(repeating: "a", count: 1194) + "  👨‍👩‍👧‍👦"
        let truncatedZwj = ChatReply.truncateQuotedText(zwjBoundary)
        XCTAssertEqual(truncatedZwj, String(repeating: "a", count: 1194))
        XCTAssertLessThanOrEqual(truncatedZwj.utf16.count, 1200)

        // availableReply(quotedText:) applies the same <= 1200 UTF-16 grapheme truncation AND preserves base.sticker (R1-W3).
        let slacking = MessageSticker(pack_id: DefaultEmojiCatalog.defaultStickerPackID, sticker_id: "slacking")
        let msg = ChatMessage(
            id: "m_sticker_quote",
            conversation_id: "c1",
            sender: ActorRef(type: "user", id: "u1", display_name: "Alice"),
            sender_user_id: "u1",
            sender_type: "user",
            content: "Original body",
            sticker: slacking,
            attachments: [],
            delivery_status: "completed",
            created_at: "2026-01-01T00:00:00Z"
        )
        let quotedReply = try XCTUnwrap(msg.availableReply(quotedText: cjk1199PlusEmoji))
        XCTAssertEqual(quotedReply.quoted_text, expected1199)
        XCTAssertLessThanOrEqual(quotedReply.quoted_text?.utf16.count ?? 0, 1200)
        XCTAssertEqual(quotedReply.sticker, slacking)
    }
}
