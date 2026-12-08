import XCTest

/// Verifies polished surfaces (Tasks, Group Tasks, Markdown chat, Settings) across Light/Dark Mode.
@MainActor
final class FrontendPolishUITests: XCTestCase {
    private let app = XCUIApplication()

    private func required(_ name: String) throws -> String {
        try XCTUnwrap(ProcessInfo.processInfo.environment[name], "Missing isolated fixture \(name)")
    }

    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    func testVisualPolishWalkthrough() throws {
        continueAfterFailure = false
        let origin = try required("NANO_UI_ORIGIN")
        let chatTitle = try required("NANO_UI_CHAT_TITLE")
        app.launchEnvironment["NANO_IM_BASE_URL"] = origin
        app.launchArguments = ["-nano.locale", "zh"]
        app.launch()

        let username = app.textFields["输入用户名"]
        if username.waitForExistence(timeout: 3) {
            capture("polish-sign-in")
            username.tap()
            username.typeText(try required("NANO_UI_USERNAME"))
            let password = app.secureTextFields["输入密码"]
            password.tap()
            password.typeText(try required("NANO_UI_PASSWORD"))
            app.buttons["登录"].tap()
        }

        // 1. Chat list + Markdown conversation + Group Tasks
        let groupRow = app.staticTexts[chatTitle].firstMatch
        XCTAssertTrue(groupRow.waitForExistence(timeout: 20))
        capture("polish-chat-list")
        groupRow.tap()
        XCTAssertTrue(app.buttons["聊天详情"].waitForExistence(timeout: 10))
        capture("polish-chat-markdown")

        app.buttons["聊天详情"].tap()
        let groupTasks = app.buttons["群任务"].firstMatch
        if groupTasks.waitForExistence(timeout: 8) {
            groupTasks.tap()
            XCTAssertTrue(app.navigationBars["本会话任务"].waitForExistence(timeout: 8))
            capture("polish-group-tasks")
            app.navigationBars.buttons.element(boundBy: 0).tap()
        }
        app.navigationBars.buttons.element(boundBy: 0).tap()
        app.navigationBars.buttons.element(boundBy: 0).tap()

        // 2. Tasks tab (2-row quick capture + multi-status badges)
        app.tabBars.buttons["任务"].tap()
        XCTAssertTrue(app.buttons["创建根任务"].waitForExistence(timeout: 10))
        capture("polish-tasks")

        // 3. Me -> Settings -> Help (CrewdenFormPage, no personal "Mini" hostname)
        app.tabBars.buttons["我的"].tap()
        XCTAssertTrue(app.buttons["设置"].waitForExistence(timeout: 10))
        app.buttons["设置"].tap()
        XCTAssertTrue(app.buttons["提醒与安装"].waitForExistence(timeout: 8))
        app.buttons["提醒与安装"].tap()
        XCTAssertTrue(app.navigationBars["提醒与安装"].waitForExistence(timeout: 8))
        XCTAssertFalse(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Mini")).firstMatch.exists)
        capture("polish-help")
    }
}
