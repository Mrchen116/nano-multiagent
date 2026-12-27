import XCTest

/// Use the signed-in dedicated simulator after LocalFirstLaunchUITests has primed its cache.
/// Run the two phases separately so the host can restart only its own isolated IM.
@MainActor
final class ChatOutboxJourneyUITests: XCTestCase {
    private let app = XCUIApplication()
    private var content = ""
    private var title = ""
    private var nextDraft: String { "Draft after " + content }
    private var composer: XCUIElement { app.textViews["Message"].firstMatch }
    private var retry: XCUIElement {
        // SwiftUI projects the bubble ID onto its child button. Require the exact
        // action label as well, since Re-edit has the same parent identifier.
        app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@ AND label == %@",
                                         "optimistic.bubble.", "Retry")).firstMatch
    }
    private var sentText: XCUIElementQuery {
        NativeChatFixture.messageLabels(in: app).matching(NSPredicate(format: "label == %@", content))
    }

    override func setUpWithError() throws {
        continueAfterFailure = false
        let origin = try NativeChatFixture.required("NANO_UI_ORIGIN")
        let url = try XCTUnwrap(URL(string: origin))
        XCTAssertEqual(url.scheme, "http")
        XCTAssertEqual(url.host, "127.0.0.1")
        XCTAssertGreaterThanOrEqual(try XCTUnwrap(url.port), 49152)
        title = try NativeChatFixture.required("NANO_UI_CHAT_TITLE")
        content = try NativeChatFixture.required("NANO_UI_PENDING_CONTENT")
        app.launchArguments = ["-nano.locale", "en"]
        app.launchEnvironment["NANO_IM_BASE_URL"] = origin
    }

    override func tearDownWithError() throws { app.terminate() }

    private func openChat() {
        app.launch()
        let row = app.staticTexts[title].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 15))
        row.tap()
        XCTAssertTrue(composer.waitForExistence(timeout: 10))
    }

    private func capture(_ name: String) {
        let image = XCTAttachment(screenshot: app.screenshot())
        image.name = name
        image.lifetime = .keepAlways
        add(image)
    }

    func testOfflineSendReleasesComposerAndLeavesRetryableBubble() throws {
        openChat()
        XCTAssertFalse(retry.exists)
        composer.tap()
        composer.typeText(content)
        XCTAssertEqual(composer.value as? String, content)
        app.buttons["Send"].tap()
        XCTAssertTrue(retry.waitForExistence(timeout: 20))
        XCTAssertEqual(sentText.count, 1)
        XCTAssertNotEqual(composer.value as? String, content)
        composer.tap()
        composer.typeText(nextDraft)
        XCTAssertEqual(composer.value as? String, nextDraft)
        capture("failed-bubble-and-independent-draft")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(app.tabBars.buttons["Chats"].waitForExistence(timeout: 5))
    }

    func testRelaunchAndExplicitRetryKeepTheNewDraft() throws {
        openChat()
        XCTAssertTrue(retry.waitForExistence(timeout: 15))
        XCTAssertEqual(sentText.count, 1)
        XCTAssertEqual(composer.value as? String, nextDraft)
        capture("recovered-before-explicit-retry")
        retry.tap()
        XCTAssertTrue(retry.waitForNonExistence(timeout: 15))
        XCTAssertTrue(sentText.firstMatch.waitForExistence(timeout: 10))
        XCTAssertEqual(sentText.count, 1)
        XCTAssertEqual(composer.value as? String, nextDraft)
        capture("confirmed-with-independent-draft")
    }
}
