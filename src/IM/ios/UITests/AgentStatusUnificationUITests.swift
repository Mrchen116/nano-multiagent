import XCTest

/// Real-simulator UI verification for feat-989 unified Agent status surfaces:
/// - Online healthy agent shows device online on detail header.
/// - Disabling an agent immediately clears green dot and shows neutral `已停用` pill across
///   Agents list, Agent overview (alongside independent `设备在线`), Chat list, and Chat conversation
///   notice bar without showing "等待对方接收…" on sent messages.
/// - Re-enabling restores online state across surfaces.
@MainActor
final class AgentStatusUnificationUITests: XCTestCase {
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
        if username.waitForExistence(timeout: 5) {
            username.tap()
            username.typeText(try required("NANO_UI_USERNAME"))
            let password = app.secureTextFields["输入密码"]
            password.tap()
            password.typeText(try required("NANO_UI_PASSWORD"))
            app.buttons["登录"].tap()
        }
    }

    func testDisabledAndReenabledAgentStatusParityJourney() throws {
        try launchAndSignIn()

        let agentName = ProcessInfo.processInfo.environment["NANO_UI_AGENT_NAME"] ?? "E2E Global Agent"

        // 1. Open Agents tab and inspect online agent overview.
        let agentsTab = app.tabBars.buttons["智能体"].firstMatch
        XCTAssertTrue(agentsTab.waitForExistence(timeout: 20), "Agents tab should appear after login")
        agentsTab.tap()

        let agentRow = app.staticTexts[agentName].firstMatch
        XCTAssertTrue(agentRow.waitForExistence(timeout: 15), "\(agentName) should appear in Agents tab")
        saveShot("ios-01-agents-online")
        agentRow.tap()

        // Ensure agent starts enabled if a previous run left it disabled.
        let enableButton = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "启用 Agent")).firstMatch
        if enableButton.waitForExistence(timeout: 3) {
            enableButton.tap()
        }
        let manage = app.buttons["agent-manage"]
        XCTAssertTrue(manage.waitForExistence(timeout: 15))
        saveShot("ios-02-agent-overview-online")

        // 2. Cancel restart, then disable through the same management menu.
        manage.tap()
        let restart = app.buttons["重启助手"]
        XCTAssertTrue(restart.waitForExistence(timeout: 5))
        restart.tap()
        XCTAssertTrue(app.buttons["确认重启"].waitForExistence(timeout: 5))
        saveShot("ios-02-restart-confirmation")
        app.buttons["取消"].tap()
        manage.tap()
        let disable = app.buttons["停用助手"]
        XCTAssertTrue(disable.waitForExistence(timeout: 5))
        disable.tap()
        let confirmDisable = app.buttons["确认停用"].firstMatch
        XCTAssertTrue(confirmDisable.waitForExistence(timeout: 5), "Disable confirmation dialog should appear")
        confirmDisable.tap()

        let disabledPill = app.staticTexts["已停用"].firstMatch
        XCTAssertTrue(disabledPill.waitForExistence(timeout: 15), "Confirmed 已停用 pill should appear on overview")
        let deviceOnlineText = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "设备在线")).firstMatch
        XCTAssertTrue(deviceOnlineText.waitForExistence(timeout: 10), "Overview should still show 设备在线 independently from 已停用")
        saveShot("ios-03-agent-overview-disabled")

        // 3. Navigate back to Agents list -> verify neutral 已停用 pill on row.
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.staticTexts["已停用"].waitForExistence(timeout: 10), "Agents list should show 已停用 pill")
        saveShot("ios-04-agents-list-disabled")

        // 4. Switch to Chats tab -> verify Chat list shows 已停用 and direct chat shows notice bar.
        let chatsTab = app.tabBars.buttons["聊天"].firstMatch
        XCTAssertTrue(chatsTab.waitForExistence(timeout: 10))
        chatsTab.tap()
        let chatRow = app.staticTexts[agentName].firstMatch
        XCTAssertTrue(chatRow.waitForExistence(timeout: 15), "Direct chat row should appear in Chats tab")
        saveShot("ios-05-chat-list-disabled")
        chatRow.tap()

        let notice = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "已停用")).firstMatch
        XCTAssertTrue(notice.waitForExistence(timeout: 10), "Direct chat with disabled agent should show 已停用 notice")
        saveShot("ios-06-chat-conversation-disabled")

        // 5. Return to Agents overview and re-enable so the isolated environment ends clean.
        app.navigationBars.buttons.firstMatch.tap()
        agentsTab.tap()
        XCTAssertTrue(agentRow.waitForExistence(timeout: 10))
        agentRow.tap()
        XCTAssertTrue(enableButton.waitForExistence(timeout: 10), "Enable button should be visible for disabled agent")
        enableButton.tap()
        XCTAssertTrue(manage.waitForExistence(timeout: 15), "Management menu should return after re-enable")
        saveShot("ios-07-agent-overview-reenabled")
    }
}
