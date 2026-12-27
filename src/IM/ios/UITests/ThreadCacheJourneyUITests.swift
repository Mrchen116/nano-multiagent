import XCTest

/// Full-app native iOS Simulator UI journey verification for `bugfix-998` structured thread cache
/// and stable first-paint rendering.
///
/// Runs the complete candidate `NanoIM.app` against the DEBUG-only credential-free local synthetic
/// transport (`NANO_UI_THREAD_CACHE_FIXTURE=1`) while keeping real on-disk GRDB `v13` SQLite
/// persistence across `app.terminate()` + cold relaunches. Explicitly does not cover live server
/// login or wire WebSocket authentication.
@MainActor
final class ThreadCacheJourneyUITests: XCTestCase {
    private var controlURL: URL!
    private var screenshotDir: URL?

    override func setUpWithError() throws {
        continueAfterFailure = false
        controlURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("nano-thread-cache-control-\(UUID().uuidString).json")
        setControl(delayMs: 0, offline: false)
        if let dir = ProcessInfo.processInfo.environment["NANO_UI_SCREENSHOT_DIR"], !dir.isEmpty {
            let url = URL(fileURLWithPath: dir, isDirectory: true)
            try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
            screenshotDir = url
        }
    }

    override func tearDownWithError() throws {
        if let controlURL, FileManager.default.fileExists(atPath: controlURL.path) {
            try? FileManager.default.removeItem(at: controlURL)
        }
    }

    private func setControl(delayMs: Int, offline: Bool) {
        let payload = #"{"delayMs":\#(delayMs),"offline":\#(offline ? "true" : "false")}"#
        try? Data(payload.utf8).write(to: controlURL, options: .atomic)
    }

    private func launchApp(resetFixtureStorage: Bool = false) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["NANO_UI_THREAD_CACHE_FIXTURE"] = "1"
        app.launchEnvironment["NANO_UI_THREAD_CACHE_CONTROL_FILE"] = controlURL.path
        if resetFixtureStorage {
            app.launchEnvironment["NANO_UI_THREAD_CACHE_RESET"] = "1"
        }
        app.launchArguments = ["-nano.locale", "en"]
        app.launch()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 20))
        return app
    }

    private func openFixtureChat(_ app: XCUIApplication) {
        let convoBtn = app.buttons.matching(NSPredicate(format: "label CONTAINS '禅'")).firstMatch
        if !convoBtn.waitForExistence(timeout: 15) {
            let convoText = app.staticTexts["禅"].firstMatch
            XCTAssertTrue(convoText.waitForExistence(timeout: 10), "Fixture conversation 禅 not found")
            convoText.tap()
        } else {
            convoBtn.tap()
        }
    }

    private func saveShot(_ app: XCUIApplication, _ name: String) {
        let shot = app.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let screenshotDir {
            try? shot.pngRepresentation.write(to: screenshotDir.appendingPathComponent("\(name).png"))
        }
    }

    private func element(_ app: XCUIApplication, contains text: String) -> XCUIElement {
        app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }

    private func messageBody(_ app: XCUIApplication, contains text: String) -> XCUIElement {
        NativeChatFixture.messageLabels(in: app).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }

    private func logGeometry(_ tag: String, app: XCUIApplication) {
        let draft = app.textViews["thread.draft"].firstMatch
        let loading = app.descendants(matching: .any)["thread.loading"].firstMatch
        let offlineEmpty = app.descendants(matching: .any)["thread.offlineEmpty"].firstMatch
        let cachedCard = app.descendants(matching: .any)["chat.cachedInteractiveCard"].firstMatch
        let tail = messageBody(app, contains: "开始实施 feat-995")
        let ok = messageBody(app, contains: "OK，开始做吧")
        let spec = element(app, contains: "feat-995-spec.md")
        print("""
        THREAD_GEOM[\(tag)] draft=\(draft.exists ? NSCoder.string(for: draft.frame) : "none") \
        loading=\(loading.exists) offlineEmpty=\(offlineEmpty.exists) cachedCard=\(cachedCard.exists) \
        tail=\(tail.exists ? NSCoder.string(for: tail.frame) : "none") \
        ok=\(ok.exists ? NSCoder.string(for: ok.frame) : "none") \
        spec=\(spec.exists ? NSCoder.string(for: spec.frame) : "none")
        """)
    }

    func testFullAppThreadCacheJourneys() throws {
        // =========================================================================
        // JOURNEY 1: Uncached first-ever open -> styled root + stable loading spinner + composer
        // =========================================================================
        setControl(delayMs: 0, offline: false)
        let app = launchApp(resetFixtureStorage: true)
        openFixtureChat(app)

        let uncachedEntry = app.buttons.matching(NSPredicate(format: "label CONTAINS '2 replies'")).firstMatch
        let richEntry = app.buttons.matching(NSPredicate(format: "label CONTAINS '5 replies'")).firstMatch
        XCTAssertTrue(uncachedEntry.waitForExistence(timeout: 15), "2 replies entry not found")
        XCTAssertTrue(richEntry.waitForExistence(timeout: 10), "5 replies entry not found")

        // Delay thread GET so we observe the uncached loading state cleanly on screen.
        setControl(delayMs: 2800, offline: false)
        uncachedEntry.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()

        let draft = app.textViews["thread.draft"].firstMatch
        XCTAssertTrue(draft.waitForExistence(timeout: 5), "Bottom composer must mount on Frame 0")
        let composerYUncached = draft.frame.minY
        let loadingIndicator = app.activityIndicators.firstMatch
        let loadingText = element(app, contains: "Loading replies")
        XCTAssertTrue(loadingIndicator.exists || loadingText.exists,
                      "Uncached first open must display stable loading state")
        XCTAssertFalse(app.descendants(matching: .any)["thread.offlineEmpty"].firstMatch.exists,
                       "Must not flash offline-empty while uncached request is in flight")
        XCTAssertTrue(messageBody(app, contains: "第二个话题：确认冷启动无缓存时的稳定加载体验").exists,
                      "Styled root bubble must be visible during loading")
        logGeometry("j1_uncached_loading", app: app)
        saveShot(app, "e2e-01-uncached-loading")

        let uncachedTail = messageBody(app, contains: "加载完成后应直接显示正常回复列表")
        XCTAssertTrue(uncachedTail.waitForExistence(timeout: 8), "Uncached thread must render live replies after delay")
        XCTAssertEqual(draft.frame.minY, composerYUncached, accuracy: 2.0,
                       "Composer must not jump vertically when live replies arrive")
        logGeometry("j1_uncached_live", app: app)
        saveShot(app, "e2e-02-uncached-live")

        // Back to main chat.
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(richEntry.waitForExistence(timeout: 10))

        // =========================================================================
        // Prime rich 5-reply thread (delay=0) so v13 SQLite + memory LRU + task_card_cache populate.
        // =========================================================================
        setControl(delayMs: 0, offline: false)
        richEntry.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        let richTail = messageBody(app, contains: "开始实施 feat-995")
        XCTAssertTrue(richTail.waitForExistence(timeout: 15), "Rich thread prime did not load")
        // Drag from the left gutter (safely outside iOS's interactive edge-back zone).
        let topPt = app.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.22))
        let botPt = app.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.85))
        topPt.press(forDuration: 0.05, thenDragTo: botPt)
        Thread.sleep(forTimeInterval: 1.5)
        logGeometry("prime_live_rich", app: app)
        saveShot(app, "e2e-02b-primed-live-rich")
        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(richEntry.waitForExistence(timeout: 10))

        // =========================================================================
        // JOURNEY 2: In-session memory LRU hit (delay=3000ms) -> immediate structured Frame 0 + 0pt jump
        // =========================================================================
        setControl(delayMs: 3000, offline: false)
        richEntry.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(richTail.waitForExistence(timeout: 1.2),
                      "In-session re-enter MUST render cached structured replies immediately before delayed HTTP returns")
        XCTAssertFalse(app.activityIndicators.firstMatch.exists,
                       "Must not show loading spinner when in-memory cache hits")
        let okBubble = messageBody(app, contains: "OK，开始做吧")
        XCTAssertTrue(okBubble.exists, "Self reply bubble must render from in-memory cache")
        XCTAssertGreaterThan(okBubble.frame.minX, 160,
                             "Self reply bubble must be right-aligned (not bare left-aligned plain text)")
        let memTailYBefore = richTail.frame.minY
        let memOkXBefore = okBubble.frame.minX
        let memComposerYBefore = draft.frame.minY
        logGeometry("j2_mem_cached", app: app)
        saveShot(app, "e2e-03a-mem-cached-bottom")

        // Wait for delayed live response to reconcile in place.
        Thread.sleep(forTimeInterval: 3.6)
        logGeometry("j2_mem_after_live", app: app)
        saveShot(app, "e2e-03b-mem-after-live")
        // Pre-fix jumped -108.7pt vertically and +252pt horizontally; post-fix stays pinned above composer.
        XCTAssertLessThanOrEqual(memTailYBefore + richTail.frame.height, memComposerYBefore + 2.0,
                                 "Cached tail reply must sit cleanly above composer on Frame 0")
        XCTAssertEqual(richTail.frame.minY, memTailYBefore, accuracy: 8.0,
                       "Tail reply must not jump vertically on in-place live reconciliation")
        XCTAssertEqual(okBubble.frame.minX, memOkXBefore, accuracy: 2.0,
                       "Self bubble alignment must not shift on live reconciliation")
        XCTAssertEqual(draft.frame.minY, memComposerYBefore, accuracy: 2.0,
                       "Composer must not jump on live reconciliation")

        app.navigationBars.buttons.element(boundBy: 0).tap()
        XCTAssertTrue(richEntry.waitForExistence(timeout: 10))

        // =========================================================================
        // JOURNEY 3: Reading history (real finger drag up) while live HTTP finishes -> stays anchored!
        // =========================================================================
        setControl(delayMs: 6500, offline: false)
        richEntry.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(richTail.waitForExistence(timeout: 1.2))

        // Real user finger drag up to historical rich reply while HTTP is still in flight.
        topPt.press(forDuration: 0.05, thenDragTo: botPt)
        Thread.sleep(forTimeInterval: 0.4)
        let cachedCard = app.descendants(matching: .any)["chat.cachedInteractiveCard"].firstMatch
        let specFile = element(app, contains: "feat-995-spec.md")
        let designFile = element(app, contains: "feat-995-design.md")
        let taskTitle = element(app, contains: "实施 feat-995：PA 电脑与助手设置管理")
        let quoteText = element(app, contains: "设计评审已通过，最终只保留两个常驻工具域")
        XCTAssertTrue(cachedCard.exists,
                      "Expected calm cached OpenUI placeholder while scrolled up during live fetch")
        XCTAssertTrue(cachedCard.label.contains("PA 怎么管理设置") && cachedCard.label.contains("Loading interactive card"),
                      "Expected online cached OpenUI placeholder label, got: \(cachedCard.label)")
        XCTAssertTrue(specFile.exists && designFile.exists,
                      "Expected both Markdown attachments to render beneath cached OpenUI placeholder")
        XCTAssertTrue(taskTitle.exists, "Expected cached Task Card summary to render before live sync")
        XCTAssertTrue(quoteText.exists, "Expected reply_to quote preview to render from cache")
        let specVisibleBeforeLive = specFile.isHittable
        logGeometry("j3_scrolled_history_cached", app: app)
        saveShot(app, "e2e-04a-scrolled-history-cached")

        // Wait for live HTTP + WKWebView OpenUI upgrade while scrolled up.
        let upgradeDeadline = Date().addingTimeInterval(8.0)
        while Date() < upgradeDeadline && cachedCard.exists {
            Thread.sleep(forTimeInterval: 0.25)
        }
        let liveOpenUIButton = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS '查离线'")).firstMatch
        _ = liveOpenUIButton.waitForExistence(timeout: 5.0)
        Thread.sleep(forTimeInterval: 0.4)
        logGeometry("j3_scrolled_history_after_live", app: app)
        saveShot(app, "e2e-04b-scrolled-history-after-live")
        XCTAssertFalse(cachedCard.exists, "Cached OpenUI placeholder must upgrade in place to live OpenUI card")
        XCTAssertTrue(specFile.waitForExistence(timeout: 3.0),
                      "Reader's historical rich reply must remain visible after live sync (not yanked to bottom)")
        if specVisibleBeforeLive {
            XCTAssertTrue(specFile.frame.minY >= 0 && specFile.frame.maxY <= app.frame.height,
                          "Scrolled-up reading position must stay in viewport instead of snapping to bottom")
        }

        // =========================================================================
        // JOURNEY 4: True process kill + cold relaunch ONLINE -> disk v13 SQLite cache hits immediately!
        // =========================================================================
        app.terminate()
        setControl(delayMs: 3500, offline: false)
        let coldApp = launchApp()
        openFixtureChat(coldApp)
        let coldRichEntry = coldApp.buttons.matching(NSPredicate(format: "label CONTAINS '5 replies'")).firstMatch
        XCTAssertTrue(coldRichEntry.waitForExistence(timeout: 15))
        coldRichEntry.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()

        let coldTail = messageBody(coldApp, contains: "开始实施 feat-995")
        let coldOk = messageBody(coldApp, contains: "OK，开始做吧")
        let coldDraft = coldApp.textViews["thread.draft"].firstMatch
        XCTAssertTrue(coldTail.waitForExistence(timeout: 1.5),
                      "Cold relaunch online MUST immediately paint v13 SQLite disk cache before 3.5s HTTP returns")
        XCTAssertFalse(coldApp.activityIndicators.firstMatch.exists,
                       "Must not show loading spinner when v13 disk cache hits")
        XCTAssertGreaterThan(coldOk.frame.minX, 160, "Disk-cached self bubble must be right-aligned")
        let coldTailYBefore = coldTail.frame.minY
        let coldComposerYBefore = coldDraft.frame.minY
        logGeometry("j4_cold_disk_cached", app: coldApp)
        saveShot(coldApp, "e2e-05a-cold-disk-cached-bottom")

        Thread.sleep(forTimeInterval: 4.0)
        logGeometry("j4_cold_disk_after_live", app: coldApp)
        saveShot(coldApp, "e2e-05b-cold-disk-after-live")
        XCTAssertLessThanOrEqual(coldTailYBefore + coldTail.frame.height, coldComposerYBefore + 2.0,
                                 "Cold disk-cached tail reply must sit cleanly above composer on Frame 0")
        XCTAssertEqual(coldTail.frame.minY, coldTailYBefore, accuracy: 8.0,
                       "Cold disk cache -> live reconciliation must not jump vertically")
        XCTAssertEqual(coldDraft.frame.minY, coldComposerYBefore, accuracy: 2.0,
                       "Cold disk cache composer must not jump vertically")

        // =========================================================================
        // JOURNEY 5: True process kill + cold relaunch OFFLINE + automatic reconnect recovery!
        // =========================================================================
        coldApp.terminate()
        setControl(delayMs: 0, offline: true)
        let offlineApp = launchApp()
        openFixtureChat(offlineApp)
        let offlineRichEntry = offlineApp.buttons.matching(NSPredicate(format: "label CONTAINS '5 replies'")).firstMatch
        XCTAssertTrue(offlineRichEntry.waitForExistence(timeout: 15),
                      "Offline main timeline must keep TopicEntryButton tappable")
        offlineRichEntry.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()

        let offlineTail = messageBody(offlineApp, contains: "开始实施 feat-995")
        XCTAssertTrue(offlineTail.waitForExistence(timeout: 5),
                      "Offline cold relaunch must render structured v13 disk cache")
        Thread.sleep(forTimeInterval: 0.8)
        XCTAssertFalse(offlineApp.buttons["Retry"].exists,
                       "Offline cached thread must suppress top ErrorNotice/Retry banner")
        logGeometry("j5_offline_cold_bottom", app: offlineApp)
        saveShot(offlineApp, "e2e-06a-offline-cold-bottom")

        let offTop = offlineApp.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.22))
        let offBot = offlineApp.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.85))
        offTop.press(forDuration: 0.05, thenDragTo: offBot)
        Thread.sleep(forTimeInterval: 0.6)
        let offlineCachedCard = offlineApp.descendants(matching: .any)["chat.cachedInteractiveCard"].firstMatch
        XCTAssertTrue(offlineCachedCard.waitForExistence(timeout: 5.0),
                      "Expected calm offline OpenUI placeholder")
        XCTAssertTrue(offlineCachedCard.label.contains("PA 怎么管理设置") && offlineCachedCard.label.contains("Cached preview"),
                      "Expected offline read-only preview hint on OpenUI placeholder, got: \(offlineCachedCard.label)")
        XCTAssertTrue(element(offlineApp, contains: "feat-995-spec.md").exists)
        XCTAssertTrue(element(offlineApp, contains: "实施 feat-995：PA 电脑与助手设置管理").exists)
        logGeometry("j5_offline_cold_rich", app: offlineApp)
        saveShot(offlineApp, "e2e-06b-offline-cold-rich")

        // Flip synthetic transport back online while staying inside ThreadView -> verify automatic recovery!
        setControl(delayMs: 0, offline: false)
        let recoverDeadline = Date().addingTimeInterval(10.0)
        while Date() < recoverDeadline && offlineCachedCard.exists {
            Thread.sleep(forTimeInterval: 0.3)
        }
        let recoveredOpenUIButton = offlineApp.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS '查离线'")).firstMatch
        _ = recoveredOpenUIButton.waitForExistence(timeout: 5.0)
        Thread.sleep(forTimeInterval: 0.4)
        logGeometry("j5_offline_recovered_live", app: offlineApp)
        saveShot(offlineApp, "e2e-06c-offline-recovered-live")
        XCTAssertFalse(offlineCachedCard.exists,
                       "Returning online must automatically refresh ThreadView and replace cached OpenUI placeholder in place")
        XCTAssertTrue(element(offlineApp, contains: "feat-995-spec.md").waitForExistence(timeout: 3.0),
                      "Attachments must remain rendered after reconnect upgrade")
    }
}
