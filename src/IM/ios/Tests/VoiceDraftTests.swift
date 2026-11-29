import XCTest
@testable import NanoIM

@MainActor
final class VoiceDraftTests: XCTestCase {
    func testAppendsToCurrentEditedDraftWithoutReformattingIt() {
        XCTAssertEqual(VoiceDraft.appending(" 明早。 ", to: ""), "明早。")
        XCTAssertEqual(VoiceDraft.appending("三点开会。", to: "明天"), "明天三点开会。")
        XCTAssertEqual(VoiceDraft.appending("Updated plan", to: "At 3."), "At 3. Updated plan")
        XCTAssertEqual(VoiceDraft.appending("Next", to: "Plan\n"), "Plan\nNext")
        XCTAssertEqual(VoiceDraft.appending("", to: "还在编辑"), "还在编辑")
    }
}
