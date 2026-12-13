import XCTest
@testable import NanoIM

final class PeopleProfileTests: XCTestCase {
    func testSignaturePatchDistinguishesUnchangedAndExplicitClear() throws {
        func patch(_ value: String?) throws -> [String: Any] {
            let body = SettingsAccountUpdate(display_name: "Lin", default_entry_node_id: nil, locale: "zh", signature: value)
            return try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(body)) as? [String: Any])
        }
        XCTAssertNil(try patch(nil)["signature"])
        XCTAssertEqual(try patch("")["signature"] as? String, "")
        XCTAssertEqual(try patch("同行")["signature"] as? String, "同行")
        XCTAssertTrue(SettingsAccountUpdate.validSignature(String(repeating: "林", count: 80)))
        XCTAssertFalse(SettingsAccountUpdate.validSignature(String(repeating: "👍🏽", count: 41)))
        XCTAssertFalse(SettingsAccountUpdate.validSignature("a\u{2028}b"))
    }

    func testDirectoryPreservesServerOrderAndPAHasNoSignature() throws {
        let json = #"{"items":[{"person":{"user_id":"a","kind":"human","display_name":"Lin","username":"lin"},"agents":[{"user_id":"b","kind":"agent","agent_id":"pa","display_name":"PA","role":"personal","signature":"hidden"}]},{"person":{"user_id":"me","kind":"human","display_name":"Lin","username":"self"},"agents":[]}],"next_cursor":"page2"}"#
        let page = try JSONDecoder().decode(ItemsPage<PersonProfile>.self, from: Data(json.utf8))
        XCTAssertEqual(page.items.map(\.id), ["a", "me"])
        XCTAssertEqual(page.items.last?.person.username, "self")
        XCTAssertNil(page.items.first?.agents.first?.visibleSignature)
        XCTAssertEqual(page.next_cursor, "page2")
    }
}
