import XCTest

/// Run with an isolated IM and spoken audio supplied to the simulator microphone.
@MainActor final class VoiceDraftUITests: XCTestCase {
    func testRecordEditAppendAndCancel() throws {
        continueAfterFailure = false
        let env = ProcessInfo.processInfo.environment
        guard let origin = env["NANO_UI_ORIGIN"], let url = URL(string: origin),
              url.host == "127.0.0.1", (url.port ?? 0) >= 49152,
              let username = env["NANO_UI_USERNAME"], let password = env["NANO_UI_PASSWORD"],
              let title = env["NANO_UI_CHAT_TITLE"] else { throw XCTSkip("Requires the isolated voice fixture") }
        let app = XCUIApplication()
        app.launchEnvironment["NANO_IM_BASE_URL"] = origin
        app.launchArguments = ["-nano.locale", "zh"]
        app.launch()
        let login = app.textFields["输入用户名"]
        if login.waitForExistence(timeout: 2) {
            login.tap(); login.typeText(username)
            let field = app.secureTextFields["输入密码"]
            field.tap(); field.typeText(password)
            app.buttons["登录"].tap()
        }
        let chat = app.staticTexts[title].firstMatch
        XCTAssertTrue(chat.waitForExistence(timeout: 20))
        chat.tap()
        let mic = app.buttons["composer.voice"]
        let editor = app.textViews["消息"]
        XCTAssertTrue(mic.waitForExistence(timeout: 20))
        let send = app.buttons["发送"].firstMatch
        XCTAssertFalse(send.isEnabled)
        print("VOICE_DRAFT_DEMO_BEGIN")
        pause(1.4)
        mic.press(forDuration: 4.5)
        let hasText = NSPredicate { _, _ in !(editor.value as? String ?? "").isEmpty }
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: hasText, object: nil)], timeout: 50), .completed)
        let first = try XCTUnwrap(editor.value as? String)
        pause(1)
        editor.tap()
        editor.typeText(" (Zoom)")
        let edited = try XCTUnwrap(editor.value as? String)
        XCTAssertTrue(edited.contains(first)); XCTAssertTrue(edited.contains("Zoom"))
        pause(1)
        mic.press(forDuration: 5)
        let appended = NSPredicate { _, _ in
            guard let value = editor.value as? String else { return false }
            return value.hasPrefix(edited) && value.count > edited.count
        }
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: appended, object: nil)], timeout: 50), .completed)
        let result = editor.value as? String
        XCTAssertTrue(send.isEnabled)
        pause(1.8)
        let point = mic.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        point.press(forDuration: 0.8, thenDragTo: point.withOffset(CGVector(dx: 0, dy: -82)), withVelocity: .slow, thenHoldForDuration: 0.6)
        XCTAssertEqual(editor.value as? String, result)
        pause(1.8)
        XCTAssertEqual(editor.value as? String, result)
        XCTAssertTrue(send.isEnabled)
        print("VOICE_DRAFT_DEMO_END")
    }

    private func pause(_ seconds: TimeInterval) { RunLoop.current.run(until: Date().addingTimeInterval(seconds)) }
}
