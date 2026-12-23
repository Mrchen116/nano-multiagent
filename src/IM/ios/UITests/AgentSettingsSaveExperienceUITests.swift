import XCTest

/// Real-simulator interactive UI verification for feat-1135 agent settings save experience:
/// - Abilities page has no bottom Save bar; toggling Computer Use commits immediately with no modal.
/// - While the node fast-returns `waiting_idle`, Tools/Skills catalog remains populated (never
///   "目录未就绪" / "Catalog unavailable") and the user can inspect Tools, navigate back without
///   an unsaved-draft block, and switch to Chats.
/// - Background `agent.config.updated` settlement surfaces a non-overlapping banner in Chats that:
///   (a) distinguishes "已允许电脑操作" + missing CuaDriver permission (naming the Mac only when
///       user action is needed), and
///   (b) uses plain outcome copy ("禅 · 记忆整理已生效") with NO device name for ordinary successes,
///   while never overlapping the top-right Compose button or bottom TabBar.
/// - Returning to Abilities shows the layered CuaDriver macOS permission card, and tapping "重新检测"
///   triggers `?refresh=1` to refresh permissions to ready.
@MainActor
final class AgentSettingsSaveExperienceUITests: XCTestCase {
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
        if username.waitForExistence(timeout: 8) {
            username.tap()
            username.typeText(try required("NANO_UI_USERNAME"))
            let password = app.secureTextFields["输入密码"]
            password.tap()
            password.typeText(try required("NANO_UI_PASSWORD"))
            app.buttons["登录"].tap()
        }
    }

    private func triggerServerPost(_ path: String) throws {
        let origin = try required("NANO_UI_ORIGIN")
        let url = try XCTUnwrap(URL(string: origin + path))
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        let sem = DispatchSemaphore(value: 0)
        var status = 0
        var reqError: Error?
        URLSession.shared.dataTask(with: request) { _, response, error in
            status = (response as? HTTPURLResponse)?.statusCode ?? 0
            reqError = error
            sem.signal()
        }.resume()
        XCTAssertEqual(sem.wait(timeout: .now() + 10), .success, "Fixture POST \(path) timed out")
        XCTAssertNil(reqError, "Fixture POST \(path) failed: \(String(describing: reqError))")
        XCTAssertEqual(status, 200, "Fixture POST \(path) returned HTTP \(status)")
    }

    private func switchControl(id: String) -> XCUIElement {
        let direct = app.switches[id].firstMatch
        if direct.exists { return direct }
        return app.descendants(matching: .switch).matching(identifier: id).firstMatch
    }

    private func tapToggle(_ toggle: XCUIElement) {
        let inner = toggle.switches.firstMatch
        if inner.exists {
            inner.tap()
        } else {
            toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)).tap()
        }
    }

    private func assertBannerDoesNotOverlapPrimaryActions() {
        let banner = app.otherElements["config-settlement-banner"].firstMatch
        XCTAssertTrue(banner.waitForExistence(timeout: 5), "Settlement banner container should exist")
        let bannerFrame = banner.frame
        XCTAssertFalse(bannerFrame.isEmpty, "Settlement banner frame must be non-empty")

        let composeBtn = app.buttons["新建聊天"].firstMatch
        if composeBtn.exists {
            XCTAssertFalse(
                bannerFrame.intersects(composeBtn.frame),
                "Settlement banner \(bannerFrame) must not overlap Compose button \(composeBtn.frame)"
            )
        }
        let tabBar = app.tabBars.firstMatch
        if tabBar.exists {
            XCTAssertFalse(
                bannerFrame.intersects(tabBar.frame),
                "Settlement banner \(bannerFrame) must not overlap TabBar \(tabBar.frame)"
            )
        }
    }

    func testImmediateCapabilityWaitingIdleAndSettlementJourney() throws {
        try launchAndSignIn()

        let agentName = ProcessInfo.processInfo.environment["NANO_UI_AGENT_NAME"] ?? "禅"
        let nodeName = ProcessInfo.processInfo.environment["NANO_UI_NODE_NAME"] ?? "Mac mini"

        // 1. Open Agents tab -> tap agent -> open Abilities (能力).
        let agentsTab = app.tabBars.buttons["智能体"].firstMatch
        XCTAssertTrue(agentsTab.waitForExistence(timeout: 20), "Agents tab should appear after login")
        agentsTab.tap()

        let agentRow = app.staticTexts[agentName].firstMatch
        XCTAssertTrue(agentRow.waitForExistence(timeout: 15), "\(agentName) should appear in Agents tab")
        agentRow.tap()

        let abilitiesRow = app.staticTexts["能力"].firstMatch
        XCTAssertTrue(abilitiesRow.waitForExistence(timeout: 15), "Abilities entry should appear on agent profile")
        abilitiesRow.tap()

        // 2. Verify catalog loaded, no bottom Save bar, and Computer Use switch starts OFF.
        let toolsTile = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "工具")).firstMatch
        XCTAssertTrue(toolsTile.waitForExistence(timeout: 15), "Tools tile should appear")
        let enabledTile = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "已启用")).firstMatch
        XCTAssertTrue(enabledTile.waitForExistence(timeout: 15), "Tools/Skills catalog should display enabled counts")
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "目录未就绪")).firstMatch.exists, "Catalog should be available before toggle")
        XCTAssertFalse(app.buttons["保存"].exists, "Abilities page must not render bottom Save bar")

        let computerToggle = switchControl(id: "agent-feature-computer_use")
        XCTAssertTrue(computerToggle.waitForExistence(timeout: 10), "Computer Use switch should exist")
        saveShot("ios-01-abilities-initial")

        // 3. Toggle Computer Use ON -> immediate submit -> waiting_idle with no confirm modal.
        tapToggle(computerToggle)
        XCTAssertFalse(app.alerts.firstMatch.exists, "Toggling Computer Use must not show confirmation alert")
        XCTAssertFalse(app.sheets.firstMatch.exists, "Toggling Computer Use must not show confirmation sheet")

        let waitingText = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "等待生效")).firstMatch
        XCTAssertTrue(waitingText.waitForExistence(timeout: 15), "Inline waiting_idle status should appear")
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "目录未就绪")).firstMatch.exists, "Catalog must NOT turn into 目录未就绪 while pending")
        XCTAssertTrue(enabledTile.exists, "Tools/Skills enabled summary must stay intact while pending")
        XCTAssertFalse(app.buttons["保存"].exists, "Bottom Save bar must remain absent while pending")
        saveShot("ios-02-abilities-waiting-idle")

        // 4. Open Tools subpage while still pending -> verify tool list renders -> navigate back.
        toolsTile.tap()
        let toolItem = app.staticTexts["read"].firstMatch
        XCTAssertTrue(toolItem.waitForExistence(timeout: 10), "Tools subpage should render tools while pending")
        saveShot("ios-03-tools-while-pending")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(waitingText.waitForExistence(timeout: 10), "Returning to Abilities should keep waiting_idle visible")

        // 5. Navigate back out of Abilities (must NOT block) and switch to Chats.
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertFalse(app.buttons["放弃修改并离开"].exists, "Leaving Abilities while pending must not prompt to discard")
        XCTAssertTrue(abilitiesRow.waitForExistence(timeout: 10), "Should return to agent profile immediately")
        app.navigationBars.buttons.element(boundBy: 0).tap()

        let chatsTab = app.tabBars.buttons["聊天"].firstMatch
        XCTAssertTrue(chatsTab.waitForExistence(timeout: 10), "Chats tab should be reachable while pending")
        chatsTab.tap()
        saveShot("ios-04-chat-while-pending")

        // 6a. Settle Computer Use while macOS Accessibility is missing -> banner distinguishes "已允许"
        //     from system-permission readiness and names Mac mini only because user action is needed.
        try triggerServerPost("/__sim/settle")
        let permBannerTitle = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", agentName, "已允许电脑操作")).firstMatch
        XCTAssertTrue(permBannerTitle.waitForExistence(timeout: 15), "Banner should clearly say 已允许电脑操作 when macOS permission is missing")
        let permBannerDetail = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", nodeName, "CuaDriver")).firstMatch
        XCTAssertTrue(permBannerDetail.waitForExistence(timeout: 5), "Banner detail should name the Mac and CuaDriver when permission is missing")
        assertBannerDoesNotOverlapPrimaryActions()
        saveShot("ios-05a-chat-toast-needs-perm")
        app.buttons["config-settlement-dismiss"].firstMatch.tap()

        // 7. Return to Abilities -> verify CuaDriver missing permissions card -> tap 重新检测 -> ready.
        agentsTab.tap()
        XCTAssertTrue(agentRow.waitForExistence(timeout: 10))
        agentRow.tap()
        XCTAssertTrue(abilitiesRow.waitForExistence(timeout: 10))
        abilitiesRow.tap()

        XCTAssertTrue(computerToggle.waitForExistence(timeout: 10))
        let permHeader = app.staticTexts["本机桌面权限"].firstMatch
        if !permHeader.waitForExistence(timeout: 5) {
            app.swipeUp()
        }
        XCTAssertTrue(permHeader.waitForExistence(timeout: 10), "Desktop permissions card should appear when Computer Use is ON")
        let missingPerm = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "CuaDriver")).firstMatch
        XCTAssertTrue(missingPerm.waitForExistence(timeout: 10), "Missing permission copy should name CuaDriver")
        saveShot("ios-06-abilities-settled-missing-perms")

        try triggerServerPost("/__sim/grant-perms")
        let recheckBtn = app.buttons["重新检测"].firstMatch
        XCTAssertTrue(recheckBtn.waitForExistence(timeout: 5), "Check again button should exist")
        recheckBtn.tap()

        let readyPerm = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "本机桌面权限已就绪")).firstMatch
        XCTAssertTrue(readyPerm.waitForExistence(timeout: 15), "Tapping 重新检测 should refresh permissions to ready via ?refresh=1")
        saveShot("ios-07-abilities-perms-ready")

        // 8. Toggle an ordinary capability (dreaming) -> leave to Chats -> settle -> verify ordinary
        //    success banner omits the device name completely and does not overlap primary actions.
        let dreamingToggle = switchControl(id: "agent-feature-dreaming")
        XCTAssertTrue(dreamingToggle.waitForExistence(timeout: 10), "Dreaming switch should exist")
        tapToggle(dreamingToggle)
        XCTAssertTrue(waitingText.waitForExistence(timeout: 15), "Dreaming toggle should enter waiting_idle")

        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(abilitiesRow.waitForExistence(timeout: 10))
        app.navigationBars.buttons.element(boundBy: 0).tap()
        chatsTab.tap()

        try triggerServerPost("/__sim/settle")
        let ordinaryBannerTitle = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", agentName, "记忆整理已生效")).firstMatch
        XCTAssertTrue(ordinaryBannerTitle.waitForExistence(timeout: 15), "Ordinary settlement banner should show 禅 · 记忆整理已生效")
        XCTAssertFalse(ordinaryBannerTitle.label.contains(nodeName), "Ordinary success banner must NOT contain device name \(nodeName)")
        let deviceLeakInBanner = app.otherElements["config-settlement-banner"].staticTexts.matching(NSPredicate(format: "label CONTAINS %@", nodeName)).firstMatch
        XCTAssertFalse(deviceLeakInBanner.exists, "Ordinary success banner must NOT mention device name anywhere")
        assertBannerDoesNotOverlapPrimaryActions()
        saveShot("ios-05b-chat-toast-ordinary-success")
    }
}
