import XCTest

/// Run with an isolated IM and spoken audio supplied to the simulator microphone.
@MainActor final class VoiceDraftUITests: XCTestCase {
    func testHoldEditLockAppendAndSlideLeftCancel() throws {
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
        XCTAssertFalse(send.exists)

        print("VOICE_DRAFT_DEMO_BEGIN")
        // 1. Empty state: spacious composer with single Mic button on the right
        pause(1.2)

        // 2. Short hold-to-record -> release -> transcribe into editable draft
        mic.press(forDuration: 3.5)
        let hasText = NSPredicate { _, _ in !(editor.value as? String ?? "").isEmpty }
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: hasText, object: nil)], timeout: 50), .completed)
        let first = try XCTUnwrap(editor.value as? String)
        XCTAssertTrue(send.waitForExistence(timeout: 5))
        XCTAssertTrue(send.isEnabled)
        pause(1.2)

        // 3. Manual keyboard edit while preserving inline mic inside composer capsule
        editor.tap()
        editor.typeText(" (Zoom)")
        let edited = try XCTUnwrap(editor.value as? String)
        XCTAssertTrue(edited.contains(first))
        XCTAssertTrue(edited.contains("Zoom"))
        pause(1.0)

        // 4. Slide UP on inline mic to lock hands-free recording, record, then tap "转文字" to append
        let inlineMicPoint = mic.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        inlineMicPoint.press(forDuration: 0.6, thenDragTo: inlineMicPoint.withOffset(CGVector(dx: 0, dy: -82)), withVelocity: .slow, thenHoldForDuration: 0.2)
        let finishBtn = app.buttons["composer.voice.finish"]
        XCTAssertTrue(finishBtn.waitForExistence(timeout: 5))
        pause(2.5)
        finishBtn.tap()
        let appended = NSPredicate { _, _ in
            guard let value = editor.value as? String else { return false }
            return value.hasPrefix(edited) && value.count > edited.count
        }
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: appended, object: nil)], timeout: 50), .completed)
        let result = try XCTUnwrap(editor.value as? String)
        XCTAssertTrue(send.isEnabled)
        pause(1.5)

        // 5. Slide LEFT on inline mic to cancel -> draft remains untouched
        let cancelPoint = mic.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        cancelPoint.press(forDuration: 0.8, thenDragTo: cancelPoint.withOffset(CGVector(dx: -120, dy: 0)), withVelocity: .slow, thenHoldForDuration: 0.8)
        XCTAssertEqual(editor.value as? String, result)
        pause(1.2)

        // 6. Slide UP to lock, then tap red Trash button to cancel -> draft remains untouched
        let lockCancelPoint = mic.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        lockCancelPoint.press(forDuration: 0.5, thenDragTo: lockCancelPoint.withOffset(CGVector(dx: 0, dy: -82)), withVelocity: .slow, thenHoldForDuration: 0.2)
        let trashBtn = app.buttons["composer.voice.cancel"]
        XCTAssertTrue(trashBtn.waitForExistence(timeout: 5))
        pause(1.0)
        trashBtn.tap()
        XCTAssertEqual(editor.value as? String, result)
        XCTAssertTrue(send.isEnabled)
        pause(1.2)
        print("VOICE_DRAFT_DEMO_END")
    }

    private func pause(_ seconds: TimeInterval) { RunLoop.current.run(until: Date().addingTimeInterval(seconds)) }
}
