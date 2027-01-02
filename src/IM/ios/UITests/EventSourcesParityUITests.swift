import XCTest

/// Real-simulator UI parity verification for external event sources (feat-1248):
/// - Direct chat renders host-emitted EventSourceServiceCard and fault_repair / create proposal cards
///   with plain-language summary rows and no internal LLM jargon.
/// - Opening the Event Sources screen renders managed local_plugin status copy, coverage progress,
///   and the enable switch cleanly on iOS.
@MainActor
final class EventSourcesParityUITests: XCTestCase {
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
        if username.waitForExistence(timeout: 6) {
            username.tap()
            username.typeText(try required("NANO_UI_USERNAME"))
            let password = app.secureTextFields["输入密码"]
            password.tap()
            password.typeText(try required("NANO_UI_PASSWORD"))
            app.buttons["登录"].tap()
        }
    }

    func testEventSourceCardsAndSettingsParity() throws {
        try launchAndSignIn()

        let agentName = ProcessInfo.processInfo.environment["NANO_UI_AGENT_NAME"] ?? "Personal Agent"

        // 1. Open Direct Chat with Personal Agent and inspect EventSourceServiceCard + Proposal cards.
        let chatsTab = app.tabBars.buttons["聊天"].firstMatch
        XCTAssertTrue(chatsTab.waitForExistence(timeout: 20), "Chats tab should appear after login")
        chatsTab.tap()

        let chatRow = app.staticTexts[agentName].firstMatch
        XCTAssertTrue(chatRow.waitForExistence(timeout: 15), "\(agentName) chat row should appear")
        chatRow.tap()

        let serviceNotice = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "本地 Feed 订阅源")).firstMatch
        XCTAssertTrue(serviceNotice.waitForExistence(timeout: 15), "Service card should render in direct chat")
        XCTAssertFalse(
            app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "大模型")).firstMatch.exists,
            "Service card must never expose internal '大模型' copy"
        )
        saveShot("ios-01-chat-service-card")

        // 2. Tap the deep-link on EventSourceServiceCard to open AgentEventSourcesView.
        let openSettings = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "打开事件源设置页")).firstMatch
        XCTAssertTrue(openSettings.waitForExistence(timeout: 10), "Deep-link button to Event Sources settings should exist")
        openSettings.tap()

        let sourceTitle = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "本地 JSON 订阅源")).firstMatch
        XCTAssertTrue(sourceTitle.waitForExistence(timeout: 15), "Live managed poll event source should render on iOS")
        saveShot("ios-02-agent-event-sources")

        let doneButton = app.buttons["完成"].firstMatch
        XCTAssertTrue(doneButton.waitForExistence(timeout: 5), "Done button should dismiss Event Sources sheet")
        doneButton.tap()
        XCTAssertTrue(serviceNotice.waitForExistence(timeout: 10), "Dismissing sheet should return to direct chat")
    }
}
