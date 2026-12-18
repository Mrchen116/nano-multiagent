import XCTest

/// Real-simulator UI verification for feat-982 unified identity card, long-press avatar @mention,
/// group member sheets, @ mention picker subtitles, and direct-agent header suppression.
@MainActor
final class UnifiedIdentityCardUITests: XCTestCase {
    private let app = XCUIApplication()

    private func required(_ name: String) throws -> String {
        try XCTUnwrap(ProcessInfo.processInfo.environment[name], "Missing isolated fixture \(name)")
    }

    private func saveShot(_ name: String) {
        let shot = app.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let dir = ProcessInfo.processInfo.environment["NANO_UI_SHOT_DIR"], !dir.isEmpty {
            let url = URL(fileURLWithPath: dir).appendingPathComponent("\(name).png")
            try? shot.pngRepresentation.write(to: url)
        }
    }

    private func launchAndSignIn() throws {
        continueAfterFailure = false
        let origin = try required("NANO_UI_ORIGIN")
        app.launchEnvironment["NANO_IM_BASE_URL"] = origin
        app.launchArguments = ["-nano.locale", "zh"]
        app.launch()

        let username = app.textFields["输入用户名"]
        if username.waitForExistence(timeout: 4) {
            username.tap()
            username.typeText(try required("NANO_UI_USERNAME"))
            let password = app.secureTextFields["输入密码"]
            password.tap()
            password.typeText(try required("NANO_UI_PASSWORD"))
            app.buttons["登录"].tap()
        }
    }

    func testTaskNoticeJourney() throws {
        try launchAndSignIn()
        let groupTitle = try required("NANO_UI_CHAT_TITLE")
        let groupRow = app.staticTexts[groupTitle].firstMatch
        XCTAssertTrue(groupRow.waitForExistence(timeout: 25))
        groupRow.tap()
        let source = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "查看原动态")).firstMatch
        XCTAssertTrue(source.waitForExistence(timeout: 12))
        saveShot("ios-notice-link")
        source.tap()
        let marker = try required("NANO_UI_MESSAGE")
        let notice = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", marker)).firstMatch
        XCTAssertTrue(notice.waitForExistence(timeout: 30))
        saveShot("ios-notice-highlight")
        // Press the assignment text. The title itself is a separate, actionable task link.
        notice.coordinate(withNormalizedOffset: CGVector(dx: 0.75, dy: 0.8)).press(forDuration: 0.75)
        XCTAssertFalse(app.buttons["引用"].exists)
        XCTAssertFalse(app.buttons["在话题中回复"].exists)
        XCTAssertFalse(app.buttons["复制正文"].exists)
        saveShot("ios-notice-press")
        let actor = notice.links["nano-action:task-operator"].firstMatch
        XCTAssertTrue(actor.waitForExistence(timeout: 5))
        actor.tap()
        XCTAssertTrue(app.buttons["关闭"].firstMatch.waitForExistence(timeout: 5))
        saveShot("ios-notice-actor")
        app.buttons["关闭"].firstMatch.tap()
        let task = notice.links.matching(NSPredicate(format: "identifier CONTAINS %@", "/tasks/")).firstMatch
        XCTAssertTrue(task.waitForExistence(timeout: 5))
        task.tap()
        XCTAssertTrue(app.navigationBars["事项详情"].waitForExistence(timeout: 10))
        saveShot("ios-notice-task")
    }

    func testUnifiedIdentityCardAndLongPressMentionJourney() throws {
        try launchAndSignIn()

        let groupTitle = ProcessInfo.processInfo.environment["NANO_UI_CHAT_TITLE"] ?? "身份卡联调群"
        let groupRow = app.staticTexts[groupTitle].firstMatch
        XCTAssertTrue(groupRow.waitForExistence(timeout: 20), "Group row \(groupTitle) should appear")
        groupRow.tap()

        // 1. Wait for Lin Xia's message avatar in the group chat.
        let linAvatar = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "查看Lin Xia的名片")).firstMatch
        XCTAssertTrue(linAvatar.waitForExistence(timeout: 15), "Lin Xia avatar button should exist")
        saveShot("ios-01-group-timeline")

        // 2. Short tap colleague avatar -> opens unified ChatContactCard (has Message, NO Mention button).
        linAvatar.tap()
        XCTAssertTrue(app.buttons["发消息"].waitForExistence(timeout: 10), "Colleague card should show 发消息")
        XCTAssertTrue(app.staticTexts["@linxia"].waitForExistence(timeout: 5), "Colleague card should show @linxia")
        XCTAssertFalse(app.buttons["提及"].exists, "Identity card must NOT have 提及 button")
        saveShot("ios-02-colleague-card")
        app.buttons["关闭"].firstMatch.tap()
        XCTAssertTrue(linAvatar.waitForExistence(timeout: 5))

        // 3. Long-press colleague avatar (>= 0.45s) -> inserts @Lin Xia without opening Sheet or contextMenu!
        linAvatar.press(forDuration: 0.7)
        let composer = app.textViews.firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 5))
        let composerValue = (composer.value as? String) ?? ""
        XCTAssertTrue(composerValue.contains("@Lin Xia"), "Long-press avatar should insert @Lin Xia into composer, got: \(composerValue)")
        XCTAssertFalse(app.buttons["复制正文"].exists, "Long-pressing avatar must NOT trigger message contextMenu")
        XCTAssertFalse(app.buttons["发消息"].exists, "Long-pressing avatar must NOT open identity card Sheet")
        saveShot("ios-03-long-press-mention")

        // 4. Trigger @ mention picker -> verify readable @username and Agent ownership subtitle (not hardcoded 真人/Agent).
        // Long-press already focused the composer at the end of "@Lin Xia "; typing "@" immediately opens the picker.
        composer.typeText("@")
        XCTAssertTrue(app.staticTexts["提及成员"].waitForExistence(timeout: 5), "@ mention picker header should appear")
        XCTAssertTrue(app.staticTexts["@linxia"].waitForExistence(timeout: 5), "@ picker should show @linxia")
        XCTAssertTrue(app.staticTexts["我管理"].waitForExistence(timeout: 5), "@ picker should show 我管理 for owned Agent")
        saveShot("ios-04-mention-picker")
        app.buttons["关闭候选"].tap()

        // 5. Open Group Details (ChatInfoView) -> verify Agent ownership subtitle + tap member to open unified Sheet!
        app.buttons["聊天详情"].tap()
        XCTAssertTrue(app.buttons["查看全部成员"].waitForExistence(timeout: 10), "ChatInfoView members header should appear")
        saveShot("ios-05-group-info")

        // Tap "查看全部成员" -> tap 禅 inside showingMembers sheet -> verify synchronous dismiss + AgentActivityView presentation!
        app.buttons["查看全部成员"].tap()
        XCTAssertTrue(app.staticTexts["我管理"].waitForExistence(timeout: 8), "Members list should show Agent owner subtitle 我管理")
        saveShot("ios-06-group-members-sheet")
        app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "禅")).firstMatch.tap()

        // Verify AgentActivityView presents cleanly with owner subtitle, 发消息, and 查看工作记录!
        XCTAssertTrue(app.buttons["发消息"].waitForExistence(timeout: 10), "Global Agent sheet from group members should show 发消息")
        XCTAssertTrue(app.staticTexts["我管理"].waitForExistence(timeout: 5), "Global Agent sheet should show owner attribution 我管理")
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "查看工作记录")).firstMatch.waitForExistence(timeout: 10), "Global Agent sheet should show 查看工作记录")
        saveShot("ios-07-agent-activity-sheet-from-members")

        // Tap 发消息 from AgentActivityView -> navigates to 1:1 DM with 禅!
        app.buttons["发消息"].tap()
        // Wait for direct-agent conversation header and tap it -> redundant 发消息 must be hidden!
        let headerTitle = app.navigationBars.buttons.matching(NSPredicate(format: "label CONTAINS %@", "禅")).firstMatch
        XCTAssertTrue(headerTitle.waitForExistence(timeout: 15), "Direct chat with 禅 should open")
        headerTitle.tap()
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "查看工作记录")).firstMatch.waitForExistence(timeout: 10), "Direct agent header should open AgentActivityView")
        XCTAssertFalse(app.buttons["发消息"].exists, "Direct agent header sheet must hide redundant 发消息")
        saveShot("ios-08-direct-agent-header-sheet")
    }
}
