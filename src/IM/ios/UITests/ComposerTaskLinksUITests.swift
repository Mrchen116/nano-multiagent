import XCTest

/// Live isolated-server UI verification for clickable, atomically deletable composer task links.
@MainActor final class ComposerTaskLinksUITests: XCTestCase {
    func testTaskReferenceComposerRenderTapAtomicDeleteAndSend() throws {
        continueAfterFailure = false
        let env = ProcessInfo.processInfo.environment
        guard let origin = env["NANO_UI_ORIGIN"], let url = URL(string: origin),
              url.host == "127.0.0.1", (url.port ?? 0) >= 49152,
              let username = env["NANO_UI_USERNAME"], let password = env["NANO_UI_PASSWORD"],
              let taskTitle = env["NANO_UI_TASK_TITLE"] else {
            throw XCTSkip("Requires an isolated IM server fixture (NANO_UI_ORIGIN/USERNAME/PASSWORD/TASK_TITLE)")
        }
        let shotsDir = env["NANO_UI_SHOTS_DIR"]

        let app = XCUIApplication()
        app.launchEnvironment["NANO_IM_BASE_URL"] = origin
        app.launchArguments = ["-nano.locale", "zh"]
        app.launch()

        let login = app.textFields["输入用户名"]
        if login.waitForExistence(timeout: 3) {
            login.tap()
            login.typeText(username)
            let field = app.secureTextFields["输入密码"]
            field.tap()
            field.typeText(password)
            app.buttons["登录"].tap()
        }

        // Open Tasks tab and enter the seeded task detail sheet/view.
        let tasksTab = app.tabBars.buttons["任务"].firstMatch
        XCTAssertTrue(tasksTab.waitForExistence(timeout: 20), "Tasks tab should appear after login")
        tasksTab.tap()

        let taskRow = app.staticTexts[taskTitle].firstMatch
        XCTAssertTrue(taskRow.waitForExistence(timeout: 20), "Seeded task row should appear")
        taskRow.tap()

        let discussButton = app.buttons["回聊天讨论并引用"].firstMatch
        if !discussButton.waitForExistence(timeout: 5) {
            // Single-goal card may require tapping the node title inside the graph sheet.
            let nodeText = app.staticTexts[taskTitle].firstMatch
            if nodeText.exists { nodeText.tap() }
        }
        XCTAssertTrue(discussButton.waitForExistence(timeout: 15), "Discuss & reference button should appear")
        discussButton.tap()

        // 1. Composer shows clean clickable task title without raw Markdown syntax.
        let editor = app.textViews["消息"].firstMatch
        XCTAssertTrue(editor.waitForExistence(timeout: 15), "Chat composer should appear")
        let seededPredicate = NSPredicate { _, _ in
            let text = (editor.value as? String) ?? ""
            return text.contains(taskTitle)
        }
        XCTAssertEqual(
            XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: seededPredicate, object: nil)], timeout: 10),
            .completed,
            "Composer should be seeded with the task title"
        )
        let initialValue = try XCTUnwrap(editor.value as? String)
        XCTAssertTrue(initialValue.contains("任务 · "), "Composer should display inline task tag prefix: \(initialValue)")
        XCTAssertFalse(initialValue.contains("]("), "Composer must not expose raw Markdown: \(initialValue)")
        XCTAssertFalse(initialValue.contains("/tasks/"), "Composer must not expose task URL: \(initialValue)")
        pause(0.6)
        saveScreenshot(named: "07-ios-composer-task-link.png", in: shotsDir)

        // 2. Tap the rendered task title on the first line inside the composer -> opens task detail while keeping draft.
        let linkTapPoint = editor.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.25))
        linkTapPoint.tap()
        XCTAssertTrue(
            app.buttons["回聊天讨论并引用"].firstMatch.waitForExistence(timeout: 12),
            "Tapping the task title inside composer should navigate to the task detail"
        )
        pause(0.5)
        saveScreenshot(named: "08-ios-tapped-to-task.png", in: shotsDir)

        // Dismiss the inner task-node sheet ("关闭") and outer task-graph sheet ("完成"), then verify draft stayed intact.
        let closeButton = app.buttons["关闭"].firstMatch
        if closeButton.waitForExistence(timeout: 5) {
            closeButton.tap()
        }
        let doneButton = app.buttons["完成"].firstMatch
        if doneButton.waitForExistence(timeout: 5) {
            doneButton.tap()
        }
        XCTAssertTrue(editor.waitForExistence(timeout: 12))
        XCTAssertEqual(editor.value as? String, initialValue, "Returning from task should preserve unsent draft")

        // 3. Tap empty area on line 2 to the right of the wrapped link to focus at end, then press ONE Backspace -> deletes entire link.
        let endPoint = editor.coordinate(withNormalizedOffset: CGVector(dx: 0.55, dy: 0.72))
        endPoint.tap()
        pause(0.5)
        editor.typeText(XCUIKeyboardKey.delete.rawValue)
        pause(0.4)
        let afterDelete = (editor.value as? String) ?? ""
        XCTAssertFalse(
            afterDelete.contains(taskTitle),
            "One Backspace right after the task link should delete the entire link, got: \(afterDelete)"
        )
        saveScreenshot(named: "09-ios-after-atomic-backspace.png", in: shotsDir)

        // 4. Re-add task link from Tasks tab, add ordinary prose after it, and send.
        let navBack = app.navigationBars.buttons.element(boundBy: 0)
        if navBack.waitForExistence(timeout: 5) { navBack.tap() }
        XCTAssertTrue(tasksTab.waitForExistence(timeout: 10))
        tasksTab.tap()
        XCTAssertTrue(taskRow.waitForExistence(timeout: 10))
        taskRow.tap()
        XCTAssertTrue(discussButton.waitForExistence(timeout: 10))
        discussButton.tap()
        XCTAssertTrue(editor.waitForExistence(timeout: 10))
        XCTAssertEqual(
            XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: seededPredicate, object: nil)], timeout: 10),
            .completed
        )
        endPoint.tap()
        pause(0.4)
        editor.typeText(" iOS实测")
        pause(0.4)
        saveScreenshot(named: "10-ios-composer-mixed.png", in: shotsDir)

        let sendButton = app.buttons["发送"].firstMatch
        XCTAssertTrue(sendButton.waitForExistence(timeout: 5))
        sendButton.tap()
        pause(1.2)
        let cleared = NSPredicate { _, _ in ((editor.value as? String) ?? "").isEmpty }
        XCTAssertEqual(
            XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: cleared, object: nil)], timeout: 10),
            .completed,
            "Composer should clear after sending"
        )
        saveScreenshot(named: "11-ios-sent-bubble.png", in: shotsDir)
    }

    private func saveScreenshot(named name: String, in dir: String?) {
        guard let dir, !dir.isEmpty else { return }
        let data = XCUIScreen.main.screenshot().pngRepresentation
        let url = URL(fileURLWithPath: dir).appendingPathComponent(name)
        try? data.write(to: url)
    }

    private func pause(_ seconds: TimeInterval) {
        RunLoop.current.run(until: Date().addingTimeInterval(seconds))
    }
}
