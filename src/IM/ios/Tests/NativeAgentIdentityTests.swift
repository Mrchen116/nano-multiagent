import XCTest
@testable import NanoIM

final class NativeAgentIdentityTests: XCTestCase {
    func testLocalSuggestionTracksNameUntilUserTakesOver() {
        var id = NativeAgentID()
        XCTAssertEqual(id.suggest(for: "小麦"), "xiaomai")
        XCTAssertEqual(id.suggest(for: " Créw Writer "), "crew-writer")
        XCTAssertEqual(id.suggest(for: "🌱"), "")
        XCTAssertEqual(id.suggest(for: String(repeating: "a", count: 128)).count, 64)
        id.edit("MY_id-8")
        XCTAssertEqual(id.suggest(for: "My next name"), "my_id-8")
        id.edit("")
        XCTAssertEqual(id.suggest(for: "Changed"), "")
    }

    func testAutomaticDirectoryRequiresTemplateAndRealID() {
        XCTAssertNil(NativeAgentID.workspace(nil, id: "notes"))
        XCTAssertNil(NativeAgentID.workspace("/users/{agent_id}", id: ""))
        XCTAssertEqual(NativeAgentID.workspace("/users/{agent_id}", id: "notes"), "/users/notes")
    }
}
