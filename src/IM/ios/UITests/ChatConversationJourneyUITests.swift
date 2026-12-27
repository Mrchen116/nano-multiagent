import XCTest

/// Exercise a dedicated, already signed-in loopback IM. Each mutation case needs
/// its own fresh conversation, and the host checks the delivered records by key.
@MainActor
final class ChatConversationJourneyUITests: XCTestCase {
    private let app = XCUIApplication()
    private var title = ""
    private var root = ""
    private var draft: XCUIElement { app.textViews["Message"].firstMatch }

    override func setUpWithError() throws {
        continueAfterFailure = false
        let origin = try NativeChatFixture.required("NANO_UI_ORIGIN")
        let url = try XCTUnwrap(URL(string: origin))
        XCTAssertEqual(url.scheme, "http")
        XCTAssertEqual(url.host, "127.0.0.1")
        XCTAssertGreaterThanOrEqual(try XCTUnwrap(url.port), 49152)
        title = try NativeChatFixture.required("NANO_UI_CHAT_TITLE")
        root = try NativeChatFixture.required("NANO_UI_MESSAGE")
        app.launchArguments = ["-nano.locale", "en"]
        app.launchEnvironment["NANO_IM_BASE_URL"] = origin
        app.launch()
        XCTAssertTrue(app.staticTexts[title].firstMatch.waitForExistence(timeout: 20))
    }

    override func tearDownWithError() throws { app.terminate() }

    private func capture(_ label: String) {
        let image = XCTAttachment(screenshot: app.screenshot())
        image.name = label
        image.lifetime = .keepAlways
        add(image)
    }

    private func body(_ text: String) -> XCUIElement {
        NativeChatFixture.messageLabels(in: app).matching(NSPredicate(format: "label == %@", text)).firstMatch
    }

    private func openChat() {
        app.staticTexts[title].firstMatch.tap()
        XCTAssertTrue(body(root).waitForExistence(timeout: 10))
        XCTAssertTrue(draft.waitForExistence(timeout: 5))
    }

    private func send(_ text: String, inThread: Bool = false) {
        let input = inThread ? app.textViews["thread.draft"].firstMatch : draft
        XCTAssertTrue(input.waitForExistence(timeout: 5))
        input.tap()
        input.typeText(text)
        XCTAssertEqual(input.value as? String, text)
        app.buttons[inThread ? "thread.send" : "Send"].tap()
        XCTAssertTrue(body(text).waitForExistence(timeout: 10))
        XCTAssertNotEqual(input.value as? String, text)
    }

    func testQuoteAndFollowUpKeepComposerAvailable() throws {
        openChat()
        body(root).press(forDuration: 0.8)
        app.menuItems["Quote"].tap()
        XCTAssertTrue(app.buttons["Remove quote"].waitForExistence(timeout: 5))
        capture("quote-selected")
        send(try NativeChatFixture.required("NANO_UI_REPLY_TEXT"))
        XCTAssertFalse(app.buttons["Remove quote"].exists)
        send(try NativeChatFixture.required("NANO_UI_FOLLOW_UP"))
        capture("main-two-sends")
    }

    func testThreadSearchReturnsToRepliesAfterDetailsAndForeground() throws {
        let first = try NativeChatFixture.required("NANO_UI_REPLY_TEXT")
        let second = try NativeChatFixture.required("NANO_UI_FOLLOW_UP")
        openChat()
        app.buttons["Conversation details"].tap()
        XCTAssertTrue(app.switches["Pin chat"].waitForExistence(timeout: 10))
        capture("conversation-details")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(body(root).waitForExistence(timeout: 5))
        XCUIDevice.shared.press(.home)
        app.activate()
        XCTAssertTrue(body(root).waitForExistence(timeout: 5))
        capture("conversation-foreground")
        body(root).press(forDuration: 0.8)
        app.menuItems["Thread"].tap()
        send(first, inThread: true)
        send(second, inThread: true)
        capture("two-thread-sends")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(draft.waitForExistence(timeout: 5))
        app.navigationBars.buttons.element(boundBy: 0).tap()
        let search = app.textFields["Search conversations"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText(second)
        let match = NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", title, second)
        let result = app.buttons.matching(match).firstMatch
        XCTAssertTrue(result.waitForExistence(timeout: 15))
        capture("thread-search-hit")
        result.tap()
        XCTAssertTrue(app.textViews["thread.draft"].waitForExistence(timeout: 10))
        XCTAssertTrue(body(first).waitForExistence(timeout: 5))
        XCTAssertTrue(body(second).waitForExistence(timeout: 5))
        capture("thread-search-destination")
    }

    func testSendStickerWithAnIndependentDraft() throws {
        let text = try NativeChatFixture.required("NANO_UI_DRAFT_CONTENT")
        openChat()
        draft.tap()
        draft.typeText(text)
        app.buttons["composer.emoji.button"].tap()
        app.buttons["Crewden Buddies"].tap()
        let sticker = app.buttons["Got it!"]
        XCTAssertTrue(sticker.waitForExistence(timeout: 5))
        sticker.tap()
        XCTAssertTrue(sticker.waitForNonExistence(timeout: 5))
        XCTAssertEqual(draft.value as? String, text)
        capture("sticker-with-independent-draft")
    }

    /// The fixture host stops only its own listener after the ready observation.
    func testMarkReadThenRecoverPreferenceWrite() async throws {
        let row = app.staticTexts[title].firstMatch
        row.press(forDuration: 0.8)
        app.buttons["Mark as read"].tap()
        XCTAssertTrue(app.buttons["Mark as read"].waitForNonExistence(timeout: 5))
        row.press(forDuration: 0.8)
        XCTAssertTrue(app.buttons["Pin"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Mark as read"].exists)
        print("1115_OBSERVATION preference-ready")
        app.buttons["Pin"].tap()
        let retry = app.buttons["Retry"].firstMatch
        XCTAssertTrue(retry.waitForExistence(timeout: 10))
        capture("pin-failed")
        print("1115_OBSERVATION preference-failed")
        try await waitForListener()
        retry.tap()
        XCTAssertTrue(retry.waitForNonExistence(timeout: 10))
        row.press(forDuration: 0.8)
        XCTAssertTrue(app.buttons["Unpin"].waitForExistence(timeout: 5))
        capture("pin-recovered")
    }

    private func waitForListener() async throws {
        let origin = try NativeChatFixture.required("NANO_UI_ORIGIN")
        let url = try XCTUnwrap(URL(string: origin + "/health"))
        let deadline = Date().addingTimeInterval(10)
        while Date() < deadline {
            if let (_, response) = try? await URLSession.shared.data(from: url),
               (response as? HTTPURLResponse)?.statusCode == 200 { return }
            try await Task.sleep(for: .milliseconds(200))
        }
        XCTFail("Isolated IM listener did not recover")
    }

    /// Only use the dedicated simulator with a synthetic image added by the fixture host.
    func testPhotoSelectionKeepsTheCurrentDraft() throws {
        let text = try NativeChatFixture.required("NANO_UI_REPLY_TEXT")
        openChat()
        draft.tap()
        draft.typeText(text)
        app.buttons["Add attachment"].tap()
        app.buttons["Photos & Videos"].tap()
        let photo = app.images.matching(NSPredicate(format: "label BEGINSWITH %@", "Photo,")).firstMatch
        XCTAssertTrue(photo.waitForExistence(timeout: 10))
        // The system picker exposes a thumbnail frame but gives the Image
        // itself no activation point. Tap the center of that observed frame.
        let frame = photo.frame
        XCTAssertFalse(frame.isEmpty)
        XCTAssertTrue(app.frame.contains(frame))
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: frame.midX, dy: frame.midY)).tap()
        let done = app.buttons["Done"]
        XCTAssertTrue(done.wait(for: \.isEnabled, toEqual: true, timeout: 5))
        done.tap()
        let remove = app.buttons["Remove photo"]
        XCTAssertTrue(remove.waitForExistence(timeout: 10))
        XCTAssertEqual(draft.value as? String, text)
        capture("photo-preview-with-draft")
        app.buttons["Send"].tap()
        XCTAssertTrue(body(text).waitForExistence(timeout: 10))
        XCTAssertTrue(remove.waitForNonExistence(timeout: 5))
        capture("photo-sent")
    }

    /// The host commits a message.discarded event through the isolated IM and
    /// broadcasts it while the conversation still owns its active read.
    func testDiscardRemovesOnlyTheAffectedMessage() throws {
        openChat()
        let removed = body(try NativeChatFixture.required("NANO_UI_DISCARD_CONTENT"))
        XCTAssertTrue(removed.waitForExistence(timeout: 10))
        capture("two-visible-messages")
        print("1115_OBSERVATION discard-ready")
        XCTAssertTrue(removed.waitForNonExistence(timeout: 15))
        XCTAssertTrue(body(root).exists)
        XCTAssertTrue(draft.exists)
        capture("only-retained-message")
        app.terminate()
        app.launch()
        XCTAssertTrue(app.staticTexts[title].firstMatch.waitForExistence(timeout: 15))
        openChat()
        XCTAssertFalse(removed.exists)
        capture("discard-survives-relaunch")
    }

    /// The host sends from a second member after this chat becomes visible.
    func testForegroundReminderKeepsBodyPrivateAndOpensItsConversation() throws {
        let destination = try NativeChatFixture.required("NANO_UI_REMINDER_TITLE")
        let content = try NativeChatFixture.required("NANO_UI_REMINDER_CONTENT")
        openChat()
        let predicate = NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", destination, "New message")
        let banner = app.buttons.matching(predicate).firstMatch
        XCTAssertFalse(banner.exists)
        print("1115_OBSERVATION reminder-ready")
        XCTAssertTrue(banner.waitForExistence(timeout: 10))
        XCTAssertFalse(banner.label.contains(content))
        XCTAssertFalse(body(content).exists)
        capture("private-reminder")
        banner.tap()
        XCTAssertTrue(app.navigationBars[destination].waitForExistence(timeout: 10))
        XCTAssertTrue(body(content).waitForExistence(timeout: 10))
        capture("reminder-destination")
    }

    func testSecondAccountKeepsOnlyItsOwnOfflineConversation() throws {
        let old = try NativeChatFixture.required("NANO_UI_PREVIOUS_CHAT_TITLE")
        XCTAssertFalse(app.staticTexts[old].exists)
        openChat()
        XCTAssertFalse(body(try NativeChatFixture.required("NANO_UI_PREVIOUS_MESSAGE")).exists)
        XCTAssertFalse(app.buttons["Retry"].exists)
        XCTAssertNotEqual(draft.value as? String, try NativeChatFixture.required("NANO_UI_PREVIOUS_DRAFT_CONTENT"))
        capture("second-account-offline")
    }
}
