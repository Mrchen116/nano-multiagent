import XCTest
@testable import NanoIM

final class TeamInviteTests: XCTestCase {
    private let current = URL(string: "https://current.example.test")!

    func testProtectedInvitesDoNotDecodeAsLegacyClipboardItems() throws {
        let data = Data(#"{"id":"inv","note":"Design","created_at":"now","status":"active","max_uses":2,"use_count":1,"can_claim":false}"#.utf8)
        let metadata = try JSONDecoder().decode(IMProtectedInvite.self, from: data)
        XCTAssertFalse(metadata.can_claim)
        XCTAssertEqual(metadata.max_uses, 2)
        XCTAssertThrowsError(try JSONDecoder().decode(IMInviteCodeItem.self, from: data))
        XCTAssertThrowsError(try JSONDecoder().decode(IMProtectedInviteClaim.self, from: data))
    }

    func testAcceptedLinksProjectOnlyTheDestinationAndInvite() throws {
        let link = try TeamInvite.parse("https://team.example.test:8443/register?invite=AB_cd-123&unrelated=discard", currentOrigin: current)
        XCTAssertEqual(link.origin.absoluteString, "https://team.example.test:8443")
        XCTAssertEqual(link.code, "AB_cd-123")
        XCTAssertEqual(try TeamInvite.parse(" AB_cd-123 ", currentOrigin: current).origin, current)
        for host in ["192.168.1.2", "10.1.2.3", "crew.local"] {
            XCTAssertEqual(try TeamInvite.parse("http://\(host):18011/register?invite=code", currentOrigin: current).origin.scheme, "http")
        }
        XCTAssertEqual(try TeamInvite.parse("https://crew.example.ts.net/register?invite=code", currentOrigin: current).origin.host, "crew.example.ts.net")
    }

    func testRejectsUnsafeOriginsAndNonInvitationURLs() {
        for input in [
            "http://example.com/register?invite=code", "javascript:alert(1)", "data:text/plain,code",
            "https://user:secret@team.example.test/register?invite=code",
            "https://team.example.test/register?invite=", "https://team.example.test/login?invite=code",
            "https://team.example.test/register?invite=first&invite=second", "https://team.example.test/register?invite=code#secret",
            "http://127.0.0.1:18011/register?invite=code", "https://team.example.test/register?invite=a%20b",
        ] { XCTAssertThrowsError(try TeamInvite.parse(input, currentOrigin: current), input) }
    }
}
