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
}
