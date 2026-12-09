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
}
