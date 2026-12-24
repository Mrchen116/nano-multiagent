import XCTest
import SwiftUI
import WebKit
@testable import NanoIM

@MainActor
final class InteractiveRuntimeTests: XCTestCase {
    private let source = """
    $minutes = "20"
    root = Stack([FormControl("每天阅读", Input("minutes", "", "number", {required:true}, $minutes)), TextContent(($minutes * 7) + " 分钟"), Button("安排阅读", Action([@Set($minutes, "30"), @SendToChat("制定计划", {kind:"reading"})]))])
    """

    func testNativeBindingAndContinuationUseCurrentStateAndAuthenticatedTransport() async throws {
        let (runtime, transport) = try await makeRuntime()
        await runtime.load()
        XCTAssertTrue(runtime.loaded, runtime.error ?? "not loaded")
        runtime.edit(try XCTUnwrap(find("Input", runtime.root)), form: nil, value: .string("35"))
        XCTAssertEqual(runtime.state["$minutes"], .string("35"))
        XCTAssertTrue(runtime.root.prettyPrinted.contains("245 分钟"))
        await runtime.flush()
        runtime.activate(try XCTUnwrap(find("Button", runtime.root)), form: nil)
        for _ in 0..<100 where runtime.busy { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertFalse(runtime.busy)
        XCTAssertTrue(runtime.submitted, runtime.error ?? "not submitted")
        let sends = await transport.sends
        XCTAssertEqual(sends.count, 1)
        XCTAssertEqual(sends[0]["interaction_reply"]["state"]["$minutes"], .string("30"))
        XCTAssertEqual(sends[0]["interaction_reply"]["event"]["message"], .string("制定计划"))
        XCTAssertEqual(sends[0]["interaction_reply"]["event"]["label"], .string("安排阅读"))
        XCTAssertEqual(sends[0]["interaction_reply"]["event"]["context"], .object(["kind": .string("reading")]))
        runtime.leave()
    }

    func testGroupConflictKeepsLocalEditUntilExplicitlyLoadingLatest() async throws {
        let (runtime, transport) = try await makeRuntime()
        runtime.chat.inbox.projectList([Conversation(
            id: "chat", title: "Chat", participants: [], participant_ids: ["viewer"], type: "group",
            owner_id: "viewer", creator_id: "viewer", is_pinned: false, is_muted: false,
            unread_count: 0, created_at: "now"
        )])
        await runtime.load()
        await transport.setConflict(true)
        runtime.edit(try XCTUnwrap(find("Input", runtime.root)), form: nil, value: .string("45"))
        await runtime.flush()
        XCTAssertTrue(runtime.conflict)
        XCTAssertEqual(runtime.state["$minutes"], .string("45"))
        await runtime.flush()
        let puts = await transport.puts
        XCTAssertEqual(puts, 1)
        await transport.setConflict(false)
        await runtime.load()
        XCTAssertEqual(runtime.state["$minutes"], .string("45"), "Generic reload must not discard a conflicting local edit")
        _ = try await runtime.describeConflict()
        await runtime.adoptRemote()
        XCTAssertFalse(runtime.conflict)
        XCTAssertEqual(runtime.state["$minutes"], .string("20"))
        runtime.leave()
    }

    func testReadOnlyExplorationDoesNotSaveOrSubmit() async throws {
        let (runtime, transport) = try await makeRuntime(readOnly: true)
        await runtime.load()
        runtime.edit(try XCTUnwrap(find("Input", runtime.root)), form: nil, value: .string("40"))
        XCTAssertTrue(runtime.root.prettyPrinted.contains("280 分钟"))
        runtime.activate(try XCTUnwrap(find("Button", runtime.root)), form: nil)
        await runtime.flush()
        let puts = await transport.puts, sends = await transport.sends
        XCTAssertEqual(puts, 0)
        XCTAssertTrue(sends.isEmpty)
        XCTAssertNotNil(runtime.error)
        runtime.leave()
    }

    func testLogoutFencesAnExistingCardFromSavingOrContinuing() async throws {
        let (runtime, transport) = try await makeRuntime()
        await runtime.load()
        _ = await runtime.client.session.signOut()
        runtime.edit(try XCTUnwrap(find("Input", runtime.root)), form: nil, value: .string("50"))
        await runtime.flush()
        runtime.activate(try XCTUnwrap(find("Button", runtime.root)), form: nil)
        for _ in 0..<100 where runtime.busy { try await Task.sleep(for: .milliseconds(10)) }
        let puts = await transport.puts, sends = await transport.sends
        XCTAssertEqual(puts, 0)
        XCTAssertTrue(sends.isEmpty)
        runtime.leave()
    }

    func testComposeUsesEditedValueAndRequiresExplicitReplacementWithoutSending() async throws {
        let source = "$draft = \"Initial\"\nroot = Stack([TextArea(\"body\", \"\", 4, null, $draft), Button(\"Adopt\", @ComposeMessage(\"chat\", $draft))])"
        let (runtime, transport) = try await makeRuntime(source: source)
        await runtime.load()
        runtime.chat.composer.drafts["chat"] = "Existing"
        runtime.chat.uploads.attachments["chat"] = [ChatAttachment(url: "/old.png")]
        runtime.edit(try XCTUnwrap(find("TextArea", runtime.root)), form: nil, value: .string("Edited"))
        runtime.activate(try XCTUnwrap(find("Button", runtime.root)), form: nil)
        for _ in 0..<100 where runtime.busy { try await Task.sleep(for: .milliseconds(10)) }
        let request = try XCTUnwrap(runtime.pendingCompose, runtime.error ?? "Expected replacement choice")
        XCTAssertEqual(runtime.chat.composer.drafts["chat"], "Existing")
        XCTAssertEqual(runtime.state["$draft"], .string("Edited"))
        // Cancel retains both sides; a second click can explicitly replace.
        runtime.pendingCompose = nil
        XCTAssertEqual(runtime.chat.uploads.attachments["chat"]?.count, 1)
        try await runtime.compose(request.target, text: request.text)
        await runtime.replaceCompose(try XCTUnwrap(runtime.pendingCompose))
        XCTAssertEqual(runtime.chat.composer.drafts["chat"], "Edited")
        XCTAssertEqual(runtime.chat.uploads.attachments["chat"], [])
        XCTAssertEqual(runtime.chat.composeRequest?.target, "chat")
        XCTAssertFalse(runtime.submitted)
        let sends = await transport.sends
        XCTAssertTrue(sends.isEmpty)
        await transport.setCanInteract(false)
        do { try await runtime.compose("chat", text: "Rejected"); XCTFail("Expired source accepted") } catch {}
        XCTAssertEqual(runtime.chat.composer.drafts["chat"], "Edited")
        await transport.setCanInteract(true)
        await transport.setTargetWritable(false)
        do { try await runtime.compose("chat", text: "Denied"); XCTFail("Read-only target accepted") } catch {}
        XCTAssertEqual(runtime.state["$draft"], .string("Edited"))
        runtime.leave()
    }

    func testIntelligentUIWebKitRendersReferenceCardsAndSVGAtPhoneWidth() async throws {
        for name in ["hotel", "dashboard"] {
            let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: name, withExtension: "json"))
            let source = try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: url))["source"].stringValue
            let (runtime, transport) = try await makeRuntime(source: try XCTUnwrap(source), catalog: "nano-iui-1")
            await runtime.load()
            let (view, coordinator, window) = mount(runtime)
            try await waitFor(view, "document.querySelectorAll('button').length > 0 && document.body.innerText.length > 100")
            XCTAssertNil(runtime.error)
            let width = try await view.evaluateJavaScript("document.documentElement.scrollWidth") as? Double
            XCTAssertLessThanOrEqual(try XCTUnwrap(width), 394, "\(name) spills outside phone width")
            if name == "hotel" {
                // Network photos may arrive later; external availability is not a renderer assertion.
                if ProcessInfo.processInfo.environment["NANO_IOS_VISUAL_NETWORK"] == "1" {
                    try await waitFor(view, "document.images[0]?.complete && document.images[0].naturalWidth > 0")
                }
                _ = try await view.evaluateJavaScript("Array.from(document.querySelectorAll('button,[role=button]')).find(button => button.textContent === 'Book').click()")
                try await waitFor(view, "document.body.innerText.includes('预订交互演示')")
            } else {
                let count = try await view.evaluateJavaScript("document.querySelectorAll('svg path,svg circle,svg rect').length") as? Int
                XCTAssertGreaterThan(try XCTUnwrap(count), 10, "Chart / funnel must contain real geometry")
            }
            let image = try await view.takeSnapshot(configuration: nil)
            let attachment = XCTAttachment(image: try XCTUnwrap(image)); attachment.name = "iOS-\(name)-393px"; attachment.lifetime = .keepAlways
            add(attachment)
            let sends = await transport.sends
            XCTAssertTrue(sends.isEmpty, "Local exploration must not call the Agent")
            _ = coordinator
            window.isHidden = true
            view.configuration.userContentController.removeScriptMessageHandler(forName: "intelligentUI", contentWorld: .page)
            runtime.leave()
        }
    }

    func testWebKitRejectsUnknownOperationAndMalformedHeight() async throws {
        let (runtime, _) = try await makeRuntime(source: #"root = Col([Title("Bridge")])"#, catalog: "nano-iui-1")
        await runtime.load()
        let (view, coordinator, window) = mount(runtime)
        defer { window.isHidden = true; InteractiveWebContent.stop(view); runtime.leave(); _ = coordinator }
        try await waitFor(view, "document.body.innerText.includes('Bridge')")
        let outcome = try await view.callAsyncJavaScript("""
            const bridge = window.webkit.messageHandlers.intelligentUI;
            const ready = await bridge.postMessage({type:'ready'});
            let rejected = 0;
            for (const packet of [{type:'nonexistent-operation'}, {type:'height', height:'100'}]) {
                try { await bridge.postMessage(packet); } catch { rejected++; }
            }
            return ready.source.includes('Bridge') && rejected === 2;
            """, arguments: [:], in: nil, contentWorld: .page)
        XCTAssertEqual(outcome as? Bool, true)
    }

    func testIntelligentUIWebKitMeetingEditsRestoreAndExplicitlyContinue() async throws {
        let source = """
        $slot = "周二 10:00"
        root = Col([Title("安排项目评审"), Form([SegmentedControl($slot, ["周二 10:00", "周三 14:00"]), Text($slot), Button("确认安排", @SendToChat("按我的选择安排会议", {kind:"meeting"}))])])
        """
        let (runtime, transport) = try await makeRuntime(source: source, catalog: "nano-iui-1")
        await runtime.load()
        let (view, coordinator, window) = mount(runtime)
        defer { window.isHidden = true; view.configuration.userContentController.removeScriptMessageHandler(forName: "intelligentUI", contentWorld: .page); runtime.leave() }
        try await waitFor(view, "document.querySelector('[role=radio][aria-checked=true]')?.textContent === '周二 10:00'")
        _ = try await view.evaluateJavaScript("Array.from(document.querySelectorAll('button')).find(button => button.textContent === '周三 14:00').click()")
        try await waitFor(view, "document.querySelector('[role=radio][aria-checked=true]')?.textContent === '周三 14:00'")
        for _ in 0..<100 where runtime.state["$slot"] != .string("周三 14:00") { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertEqual(runtime.state["$slot"], .string("周三 14:00"))
        await runtime.flush()
        var sends = await transport.sends
        XCTAssertTrue(sends.isEmpty)
        _ = try await view.evaluateJavaScript("Array.from(document.querySelectorAll('button')).find(button => button.textContent === '确认安排').click()")
        for _ in 0..<200 where !runtime.submitted { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertTrue(runtime.submitted, runtime.error ?? "Not submitted")
        sends = await transport.sends
        XCTAssertEqual(sends.count, 1)
        XCTAssertEqual(sends.first?["interaction_reply"]["state"]["$slot"], .string("周三 14:00"))
        XCTAssertEqual(sends.first?["interaction_reply"]["event"]["message"], .string("按我的选择安排会议"))
        XCTAssertEqual(sends.first?["interaction_reply"]["event"]["label"], .string("确认安排"))
        XCTAssertNil(runtime.error)
        await runtime.load()
        XCTAssertEqual(runtime.state["$slot"], .string("周三 14:00"))
        do { _ = try await runtime.webRequest(.object(["type": .string("action")]), generation: coordinator.generation); XCTFail("Old page accepted after reload") } catch {}
        let generation = runtime.webID
        runtime.setReadOnly(true)
        do {
            _ = try await runtime.webRequest(.object(["type": .string("tool"), "name": .string("continue_conversation"), "args": .object(["message": .string("forbidden")])]), generation: generation)
            XCTFail("Read-only submission accepted")
        } catch {}
        _ = await runtime.client.session.signOut()
        do { _ = try await runtime.webRequest(.object(["type": .string("ready")]), generation: generation); XCTFail("Logged-out page accepted") } catch {}
    }

    private func mount(_ runtime: InteractiveRuntime) -> (WKWebView, InteractiveWebContent.Coordinator, UIWindow) {
        let coordinator = InteractiveWebContent.Coordinator(runtime: runtime) { _ in }
        let view = coordinator.makeWebView()
        view.isOpaque = true; view.backgroundColor = .white
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first!
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
        let controller = UIViewController(); window.rootViewController = controller
        controller.view.backgroundColor = .white
        controller.view.addSubview(view); view.frame = CGRect(x: 0, y: 0, width: 393, height: 800)
        window.makeKeyAndVisible()
        return (view, coordinator, window)
    }

    func testIntelligentUIHtmlFrameCannotUseNativeAuthority() async throws {
        let html = """
        <p>Isolated content</p><script>addEventListener('message', async () => {
          try { await window.webkit.messageHandlers.intelligentUI.postMessage({type:'tool',name:'continue_conversation',args:{message:'forbidden'}}); parent.postMessage('unexpected', '*'); }
          catch { parent.postMessage('blocked', '*'); }
        });</script>
        """
        let source = "root = Col([HtmlView(\(JSONValue.string(html).prettyPrinted), 140)])"
        let (runtime, transport) = try await makeRuntime(source: source, catalog: "nano-iui-1")
        await runtime.load()
        let (view, coordinator, window) = mount(runtime)
        defer { window.isHidden = true; view.configuration.userContentController.removeScriptMessageHandler(forName: "intelligentUI", contentWorld: .page); runtime.leave(); _ = coordinator }
        try await waitFor(view, "document.querySelector('iframe') !== null")
        _ = try await view.evaluateJavaScript("window.addEventListener('message', event => {if (['blocked','unexpected'].includes(event.data)) window.frameResult = event.data}); const frame = document.querySelector('iframe'); frame.addEventListener('load', () => frame.contentWindow.postMessage('try', '*')); frame.contentWindow.postMessage('try', '*')")
        try await waitFor(view, "window.frameResult === 'blocked'")
        let sends = await transport.sends
        XCTAssertTrue(sends.isEmpty)
    }

    func testIntelligentUICardReadsOnlyItsOwnProtectedAttachment() async throws {
        let path = "/im/v1/conversations/chat/images/first"
        let attachments = [
            ChatAttachment(url: path, content_type: "image/png", file_name: "before.png"),
            ChatAttachment(url: "/im/v1/conversations/other/images/foreign", content_type: "image/png"),
        ]
        let (runtime, transport) = try await makeRuntime(readOnly: true,
            source: "root = Col([AttachmentImage(1, \"Before\")])", catalog: "nano-iui-1", attachments: attachments)
        await runtime.load()
        let generation = runtime.webID
        func fetch(_ index: Double) async throws -> JSONValue {
            try await runtime.webRequest(.object(["type": .string("attachment-image"), "index": .number(index)]), generation: generation)
        }

        let image = try await fetch(1)
        XCTAssertEqual(image["mime"], .string("image/png"))
        XCTAssertNotNil(image["data"].stringValue.flatMap { Data(base64Encoded: $0) }.flatMap { UIImage(data: $0) })
        for index in [0, 1.5, 2, 3, Double.greatestFiniteMagnitude] {
            do { _ = try await fetch(index); XCTFail("Unexpected attachment index accepted: \(index)") } catch {}
        }
        let requests = await transport.imageRequests
        XCTAssertEqual(requests, [path + "?view=thumbnail"])

        runtime.leave()
        do { _ = try await fetch(1); XCTFail("Detached card could still fetch an attachment") } catch {}
    }

    func testIntelligentUIWebKitOpensHistoryImageAndKeepsFailedAttachmentFallback() async throws {
        let before = ChatAttachment(url: "/im/v1/conversations/chat/images/first", content_type: "image/png", file_name: "before.png")
        let after = ChatAttachment(url: "/im/v1/conversations/chat/images/unavailable", content_type: "image/png", file_name: "after.png")
        let source = """
        root = Col([AttachmentImage(1, "Before"), AttachmentImage(2, "After"), Button("Continue", @SendToChat("Continue"))])
        """
        let (runtime, transport) = try await makeRuntime(readOnly: true, source: source, catalog: "nano-iui-1", attachments: [before, after, before])
        await runtime.load()
        let (view, coordinator, window) = mount(runtime)
        defer {
            window.isHidden = true
            view.configuration.userContentController.removeScriptMessageHandler(forName: "intelligentUI", contentWorld: .page)
            runtime.leave()
        }
        try await waitFor(view, """
        document.querySelector('img[alt="Before"]')?.naturalWidth === 2 &&
        document.querySelector('[role="img"][aria-label="After"]') !== null &&
        document.querySelector('fieldset').disabled && !document.querySelector('fieldset').inert
        """)
        for _ in 0..<100 where runtime.fallbackAttachmentIndexes != [1] { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertEqual(runtime.fallbackAttachmentIndexes, [1], "Hide repeated tiles for the visible image and keep the failed image entry")
        XCTAssertNil(runtime.error, "An unavailable image should not invalidate the entire card")

        _ = try await view.evaluateJavaScript("document.querySelector('[data-attachment-preview]').click()")
        for _ in 0..<100 where runtime.attachmentPreview == nil { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertEqual(runtime.attachmentPreview?.size.width, 2)
        let images = await transport.imageRequests
        XCTAssertTrue(images.contains(before.url + "?view=thumbnail"))
        XCTAssertEqual(images.filter { $0 == before.url }.count, 1)
        let sends = await transport.sends
        XCTAssertTrue(sends.isEmpty)

        coordinator.webViewWebContentProcessDidTerminate(view)
        XCTAssertEqual(runtime.fallbackAttachmentIndexes, [0, 1, 2])
        XCTAssertNil(runtime.attachmentPreview)
    }

    func testIntelligentUIConnectedToolsAndComposeStayInNativeSession() async throws {
        let (runtime, transport) = try await makeRuntime(source: "root = Col([Text(\"Tools\")])", catalog: "nano-iui-1")
        await runtime.load()
        let generation = runtime.webID
        let rows = try await runtime.webRequest(.object(["type": .string("tool"), "name": .string("conversation_messages"), "args": .object([:])]), generation: generation)
        XCTAssertEqual(rows, .array([]))
        _ = try await runtime.webRequest(.object(["type": .string("action"), "event": .object(["type": .string("ComposeMessage"), "params": .object(["target": .string("chat"), "text": .string("会议草稿")])])]), generation: generation)
        XCTAssertEqual(runtime.chat.composer.drafts["chat"], "会议草稿")
        var sends = await transport.sends
        XCTAssertTrue(sends.isEmpty)
        _ = try await runtime.webRequest(.object(["type": .string("tool"), "name": .string("continue_conversation"), "args": .object(["message": .string("安排评审"), "context": .object(["kind": .string("meeting")])])]), generation: generation)
        sends = await transport.sends
        XCTAssertEqual(sends.count, 1)
        XCTAssertEqual(sends.first?["interaction_reply"]["event"]["context"], .object(["kind": .string("meeting")]))
        for path in ["https://outside.test/im/v1/intelligent-ui/api/wiki", "/im/v1/auth/refresh"] {
            do { _ = try await runtime.webRequest(.object(["type": .string("resource"), "path": .string(path)]), generation: generation); XCTFail("Unregistered resource accepted") } catch {}
        }
        runtime.leave()
    }

    func testIntelligentUIReloadDoesNotLatchTemporaryAgentUnavailability() async throws {
        let (runtime, transport) = try await makeRuntime(source: "root = Col([Text(\"Ready\")])", catalog: "nano-iui-1")
        await transport.setCanInteract(false)
        await runtime.load()
        XCTAssertFalse(runtime.readOnly, "Temporary Agent unavailability does not turn a card into history")
        await transport.setCanInteract(true)
        await runtime.load()
        XCTAssertFalse(runtime.readOnly)
        let oldCoordinator = InteractiveWebContent.Coordinator(runtime: runtime) { _ in }
        let oldView = oldCoordinator.makeWebView()
        await runtime.load()
        oldCoordinator.webViewWebContentProcessDidTerminate(oldView)
        oldCoordinator.webView(oldView, didFailProvisionalNavigation: nil, withError: URLError(.cancelled))
        XCTAssertTrue(runtime.loaded)
        XCTAssertNil(runtime.error)
        oldView.configuration.userContentController.removeScriptMessageHandler(forName: "intelligentUI", contentWorld: .page)
        runtime.leave()
    }

    func testIntelligentUICardFitsNativeChatAndReceivesReadOnlyChanges() async throws {
        let source = """
        $slot = "周二 10:00"
        root = Col([Title("安排项目评审"), Text("请选择时间，确认后再交给助手安排。"), Form([SegmentedControl($slot, ["周二 10:00", "周三 14:00"]), Text($slot), Button("确认安排", @SendToChat("安排会议"))])])
        """
        let (runtime, _) = try await makeRuntime(source: source, catalog: "nano-iui-1")
        var message = runtime.message; message.content = "请选择会议时间。"
        func content(_ readOnly: Bool) -> AnyView {
            AnyView(ScrollView { ChatMessageView(client: runtime.client, chat: runtime.chat, message: message,
                selfID: "viewer", readOnly: readOnly, refreshed: {}).padding(16) })
        }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene); window.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
        let controller = UIHostingController(rootView: content(false)); window.rootViewController = controller
        controller.view.backgroundColor = .white; window.makeKeyAndVisible()
        defer { window.isHidden = true; window.rootViewController = nil }
        func webView(_ parent: UIView) -> WKWebView? {
            (parent as? WKWebView) ?? parent.subviews.lazy.compactMap { webView($0) }.first
        }
        for _ in 0..<100 where webView(controller.view) == nil { try await Task.sleep(for: .milliseconds(20)) }
        let view = try XCTUnwrap(webView(controller.view))
        try await waitFor(view, "document.body.innerText.includes('确认安排')")
        // WebKit can reflow text after the first DOM read when the native
        // width settles. Compare the native frame against the current DOM.
        var contentHeight = 0.0
        var matchedPreviousRead = false
        var matchedStableHeight = false
        for _ in 0..<100 {
            let measured = try await view.evaluateJavaScript("document.getElementById('root').getBoundingClientRect().height") as? Double
            contentHeight = try XCTUnwrap(measured)
            let matches = contentHeight > 0 && abs(view.bounds.height - contentHeight) <= 2
            matchedStableHeight = matches && matchedPreviousRead
            if matchedStableHeight { break }
            matchedPreviousRead = matches
            try await Task.sleep(for: .milliseconds(50))
        }
        XCTAssertEqual(view.bounds.width, 361, accuracy: 1)
        XCTAssertTrue(matchedStableHeight, "The whole card must fit the native scroll flow (native \(view.bounds.height), DOM \(contentHeight))")
        // UIKit's CPU snapshot omits WebKit's separately composited surface.
        let image = try await view.takeSnapshot(configuration: nil)
        let attachment = XCTAttachment(image: try XCTUnwrap(image)); attachment.name = "iOS-native-chat-meeting-body"; attachment.lifetime = .keepAlways; add(attachment)
        controller.rootView = content(true)
        try await waitFor(view, "document.querySelector('fieldset').disabled")
    }

    func testManagedCardReattachesTheSamePageAndDraft() async throws {
        let (runtime, transport) = try await makeRuntime(source: #"root = Col([Title("Warm card"), Text("Reuse")])"#, catalog: "nano-iui-1")
        let cache = InteractiveCardPresentations()
        let entry = InteractiveCardPresentation(identity: .init(runtime.message), runtime: runtime, cache: cache)
        entry.visible = true
        entry.activate()
        for _ in 0..<100 where !runtime.loaded { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(runtime.loaded)
        let first = try XCTUnwrap(entry.webView())
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
        let controller = UIViewController()
        window.rootViewController = controller
        first.frame = CGRect(x: 0, y: 0, width: 360, height: 320)
        controller.view.addSubview(first)
        window.makeKeyAndVisible()
        defer { window.isHidden = true; cache.clear() }

        try await waitFor(first, "document.getElementById('root')?.textContent.includes('Warm card')")
        for _ in 0..<150 where !entry.ready { try await Task.sleep(for: .milliseconds(20)) }
        guard entry.ready else {
            XCTFail(runtime.error ?? "The rendered card did not publish its first height to the native bridge")
            return
        }
        let generation = runtime.webID
        let firstLease = runtime.presentationLease
        XCTAssertTrue(runtime.acceptsPresentation(generation))
        entry.detach()
        XCTAssertNil(first.superview, "A cached WebKit document must leave the native hierarchy when offscreen")
        XCTAssertFalse(runtime.acceptsPresentation(generation))
        entry.visible = true
        entry.activate()
        XCTAssertTrue(first === entry.webView())
        XCTAssertNotEqual(runtime.presentationLease, firstLease)
        let reads = await transport.draftReads
        XCTAssertEqual(reads, 1)
        runtime.chat.access.beginChecking(runtime.message.conversation_id)
        XCTAssertFalse(runtime.acceptsPresentation(generation))
        XCTAssertNil(entry.webView())
        cache.clear()
        XCTAssertFalse(entry.admitted)
    }

    func testProvisionalCardOnlyRemountsAfterTheBridgeIsAttached() async throws {
        let (runtime, transport) = try await makeRuntime(source: #"root = Text("Warm card")"#, catalog: "nano-iui-1")
        let cache = InteractiveCardPresentations()
        let entry = InteractiveCardPresentation(identity: .init(runtime.message), runtime: runtime, cache: cache)
        defer { cache.clear() }
        entry.visible = true
        entry.activate()
        for _ in 0..<100 where !runtime.loaded { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(runtime.loaded)
        let provisional = try XCTUnwrap(entry.webView())
        XCTAssertFalse(entry.ready)
        entry.detach()
        entry.visible = true
        XCTAssertNil(entry.webView(), "Layout alone cannot launch a page before it has a lease")
        entry.activate()
        let replacement = try XCTUnwrap(entry.webView())
        XCTAssertFalse(provisional === replacement)
        XCTAssertTrue(runtime.acceptsPresentation(runtime.webID))
        let reads = await transport.draftReads
        XCTAssertEqual(reads, 1, "Discarding a provisional page does not discard the draft")
    }

    func testCardPresentationReclaimsOffscreenPagesWithoutBlockingVisibleCards() async throws {
        let (fixture, _) = try await makeRuntime(catalog: "nano-iui-1")
        let cache = InteractiveCardPresentations()
        let entries = (0..<5).map { index in
            var message = fixture.message
            message.id = "card-\(index)"
            let runtime = InteractiveRuntime(client: fixture.client, message: message, chat: fixture.chat, readOnly: false)
            let entry = InteractiveCardPresentation(identity: .init(message), runtime: runtime, cache: cache)
            entry.visible = true
            return entry
        }
        defer { cache.clear() }
        for entry in entries.prefix(4) { entry.activate() }
        entries[0].detach()
        entries[4].activate()
        XCTAssertFalse(entries[0].admitted)
        XCTAssertEqual(entries.filter(\.admitted).count, 4)

        entries[0].visible = true
        entries[0].activate()
        XCTAssertTrue(entries.allSatisfy(\.attached))

        entries[1].detach()
        XCTAssertFalse(entries[1].admitted)
        XCTAssertEqual(entries.filter(\.admitted).count, 4)
    }

    func testReplacingCardSourceDoesNotDisplaceUnresolvedDraft() async throws {
        let (initial, transport) = try await makeRuntime(catalog: "nano-iui-1")
        await initial.load()
        let edit: JSONValue = .object(["type": .string("state"), "touched": .bool(true), "sequence": .number(1),
                                       "state": .object(["choice": .string("local")])])
        _ = try await initial.webRequest(edit, generation: initial.webID)
        await transport.failDraftWrites(true)
        var changed = initial.message
        changed.interactive = MessageInteractive(format: "openui", catalog_version: "nano-iui-1", source: #"root = Text("Updated")"#)
        let replacement = InteractiveRuntime(client: initial.client, message: changed, chat: initial.chat, readOnly: false)
        await replacement.load()
        XCTAssertFalse(replacement.loaded)
        let coordinator = initial.chat.interactionDrafts
        XCTAssertTrue(coordinator.runtime(changed.conversation_id, messageID: changed.id) === initial)
        XCTAssertTrue(initial.hasUnresolvedEdits)
        await transport.failDraftWrites(false)
        await replacement.load()
        XCTAssertTrue(replacement.loaded)
        XCTAssertFalse(initial.hasUnresolvedEdits)
        XCTAssertEqual(replacement.state["choice"], .string("local"))
    }

    func testWarmDraftCheckOnlyReplacesAPageForANewRemoteRevision() async throws {
        let (runtime, transport) = try await makeRuntime(catalog: "nano-iui-1")
        await runtime.load()
        let original = runtime.webID
        await runtime.refreshPresentationDraft()
        XCTAssertEqual(runtime.webID, original)
        await transport.replaceRemoteDraft(.object(["choice": .string("other device")]))
        await runtime.refreshPresentationDraft()
        XCTAssertNotEqual(runtime.webID, original)
        XCTAssertEqual(runtime.state["choice"], .string("other device"))
    }

    func testReplacingAGroupCardKeepsTheConflictOnTheOriginalDraft() async throws {
        let (initial, transport) = try await makeRuntime(catalog: "nano-iui-1")
        await initial.chat.conversationUpdates.inspectConversation("chat")
        var group = try XCTUnwrap(initial.chat.inbox.inspectedConversation)
        group.type = "group"
        initial.chat.inbox.showDetail(group)
        await initial.load()
        let edit: JSONValue = .object(["type": .string("state"), "touched": .bool(true), "sequence": .number(1),
                                       "state": .object(["choice": .string("local")])])
        _ = try await initial.webRequest(edit, generation: initial.webID)
        await transport.setConflict(true)
        var changed = initial.message
        changed.interactive = MessageInteractive(format: "openui", catalog_version: "nano-iui-1", source: #"root = Text("Updated")"#)
        let replacement = InteractiveRuntime(client: initial.client, message: changed, chat: initial.chat, readOnly: false)
        await replacement.load()
        XCTAssertFalse(replacement.loaded)
        let drafts = initial.chat.interactionDrafts
        XCTAssertTrue(drafts.runtime("chat", messageID: "card") === initial)
        XCTAssertEqual(drafts.failure("chat", messageID: "card")?.reason, .conflict)
        _ = try await initial.describeConflict()
        let adopted = await initial.adoptRemote()
        XCTAssertTrue(adopted)
        await replacement.load()
        XCTAssertTrue(replacement.loaded)
        XCTAssertNil(drafts.failure("chat", messageID: "card"))
    }

    func testWebKitRoutesCardLinkThroughNativeChatWithoutReplacingTheCard() async throws {
        let (runtime, _) = try await makeRuntime(source: #"root = Col([Title("项目评审"), Text("[查看会议消息](/chat/c_a3lezz?message_id=m1)")])"#, catalog: "nano-iui-1")
        await runtime.load()
        var opened: [URL] = []
        runtime.openURL = { opened.append($0) }
        let (view, coordinator, window) = mount(runtime)
        defer { window.isHidden = true; InteractiveWebContent.stop(view); runtime.leave(); _ = coordinator }
        try await waitFor(view, "document.querySelector('a')?.innerText.includes('查看会议消息')")
        let page = try XCTUnwrap(view.url)
        _ = try await view.evaluateJavaScript("document.querySelector('a').click()")
        for _ in 0..<100 where opened.isEmpty { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertEqual(opened.map(\.absoluteString), ["https://im.example.test/chat/c_a3lezz?message_id=m1"])
        XCTAssertEqual(view.url, page)
        let visible = try await view.evaluateJavaScript("document.querySelector('a')?.innerText.includes('查看会议消息')")
        XCTAssertEqual(visible as? Bool, true)

        // A main-frame navigation outside the bundled document must be refused
        // by WebKit's actual delegate, including builds with strict concurrency.
        view.load(URLRequest(url: try XCTUnwrap(URL(string: "about:blank"))))
        for _ in 0..<100 where view.isLoading { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertFalse(view.isLoading)
        XCTAssertEqual(view.url, page)
        XCTAssertEqual(opened.count, 1)
    }

    func testOpenURLSupportsSafeRelativeIMPathsAndRejectsUnsafeSchemes() async throws {
        let (runtime, _) = try await makeRuntime(source: #"root = Col([Text("Links")])"#, catalog: "nano-iui-1")
        await runtime.load()
        var opened: [URL] = []
        runtime.openURL = { opened.append($0) }
        let generation = runtime.webID

        _ = try await runtime.webRequest(
            .object([
                "type": .string("action"),
                "event": .object([
                    "type": .string("open_url"),
                    "params": .object(["url": .string("/chat/c_a3lezz?message_id=m1")])
                ])
            ]),
            generation: generation
        )
        _ = try await runtime.webRequest(
            .object([
                "type": .string("action"),
                "event": .object([
                    "type": .string("open_url"),
                    "params": .object(["url": .string("https://example.com/docs")])
                ])
            ]),
            generation: generation
        )
        XCTAssertEqual(opened.map(\.absoluteString), [
            "https://im.example.test/chat/c_a3lezz?message_id=m1",
            "https://example.com/docs",
        ])

        for unsafe in ["//evil.test/chat/c1", "javascript:alert(1)", "file:///etc/passwd"] {
            do {
                _ = try await runtime.webRequest(
                    .object([
                        "type": .string("action"),
                        "event": .object([
                            "type": .string("open_url"),
                            "params": .object(["url": .string(unsafe)])
                        ])
                    ]),
                    generation: generation
                )
                XCTFail("Expected unsafe URL to be rejected: \(unsafe)")
            } catch {}
        }
        runtime.leave()
    }

    private func waitFor(_ view: WKWebView, _ expression: String) async throws {
        let started = ContinuousClock.now
        var loadingPolls = 0
        var scriptErrors = 0
        var lastError = "none"
        for _ in 0..<300 {
            if view.isLoading { loadingPolls += 1 }
            do {
                if try await view.evaluateJavaScript(expression) as? Bool == true { return }
            } catch {
                scriptErrors += 1
                let failure = error as NSError
                lastError = "\(failure.domain)/\(failure.code)"
            }
            try await Task.sleep(for: .milliseconds(50))
        }
        // Keep the same assertion budget. Never dump card text, URLs or bridge payloads.
        XCTFail("""
            WebKit did not satisfy: \(expression)
            elapsed=\(started.duration(to: .now)) attached=\(view.window != nil) loading=\(view.isLoading) \
            loadingPolls=\(loadingPolls)/300 progress=\(view.estimatedProgress) \
            scriptErrors=\(scriptErrors) lastError=\(lastError)
            """)
        throw NSError(domain: "InteractiveWebTest", code: 1)
    }

    private func find(_ kind: String, _ value: JSONValue) -> JSONValue? {
        if value["typeName"].stringValue == kind { return value }
        for child in value.arrayValue ?? Array(value.objectValue?.values ?? [:].values) {
            if let found = find(kind, child) { return found }
        }
        return nil
    }
    private func makeRuntime(readOnly: Bool = false, source override: String? = nil, catalog: String = "nano-1", attachments: [ChatAttachment] = []) async throws -> (InteractiveRuntime, InteractiveTestTransport) {
        let user = AuthUser(id: "viewer", username: "viewer", display_name: "Viewer", owner_id: "viewer", locale: "zh", membership_status: "active", is_company_admin: false, owned_node_ids: [], created_at: "now")
        let pair = TokenPair(access_token: "test", refresh_token: "test", user: user)
        let transport = InteractiveTestTransport(pair: try pair.responseFixture())
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        let session = Session(baseURL: URL(string: "https://im.example.test")!, transport: transport, credentials: LocalMemoryCredentials(), sendAttempts: SendAttemptStore(directory: directory))
        _ = try await session.login(username: "viewer", password: "test")
        let client = IMClient(baseURL: session.baseURL, session: session)
        let chat = ChatStore(client: client, user: user)
        var message = try JSONDecoder().decode(ChatMessage.self, from: Data(#"{"id":"card","conversation_id":"chat","sender":{"type":"agent","id":"agent"},"sender_user_id":"agent","sender_type":"agent","content":"阅读安排","attachments":[],"delivery_status":"completed","created_at":"now"}"#.utf8))
        message.attachments = attachments
        message.interactive = MessageInteractive(format: "openui", catalog_version: catalog, source: override ?? source)
        return (InteractiveRuntime(client: client, message: message, chat: chat, readOnly: readOnly), transport)
    }
}

private actor InteractiveTestTransport: HTTPTransport {
    let pair: Data
    var puts = 0
    var sends: [JSONValue] = []
    var imageRequests: [String] = []
    private(set) var draftReads = 0
    private var draftWritesUnavailable = false
    private var conflict = false
    private var canInteract = true
    private var targetWritable = true
    private var revision = 0
    private var state: JSONValue = .object([:])
    init(pair: Data) { self.pair = pair }
    func setCanInteract(_ value: Bool) { canInteract = value }
    func setTargetWritable(_ value: Bool) { targetWritable = value }
    func setConflict(_ value: Bool) { conflict = value }
    func failDraftWrites(_ disabled: Bool) { draftWritesUnavailable = disabled }
    func replaceRemoteDraft(_ state: JSONValue) { revision += 1; self.state = state }
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let path = request.url!.path
        var status = 200, data = Data("{}".utf8)
        if path.hasSuffix("/login") || path.hasSuffix("/refresh") { data = pair }
        else if path.contains("/images/") {
            imageRequests.append(path + (request.url?.query.map { "?" + $0 } ?? ""))
            let png = Data(base64Encoded: "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4zwAE/wEHAAH/4iOeWQAAAABJRU5ErkJggg==")!
            let status = path.hasSuffix("/unavailable") ? 404 : request.value(forHTTPHeaderField: "Authorization") == "Bearer test" ? 200 : 401
            return (png, HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": "image/png"])!)
        }
        else if path.hasSuffix("/interaction-state") {
            if request.httpMethod == "PUT" {
                puts += 1
                if draftWritesUnavailable { status = 503 }
                else if conflict { status = 409; data = Data(#"{"detail":{"code":"interaction_draft_conflict","message":"Draft changed"}}"#.utf8) }
                else { revision += 1; state = try JSONDecoder().decode(JSONValue.self, from: request.httpBody!)["state"] }
            } else if request.httpMethod == "GET" { draftReads += 1 }
            if status == 200 { data = try JSONEncoder().encode(JSONValue.object(["draft_revision": .number(Double(revision)), "state": state, "submission_message_id": .null, "can_interact": .bool(canInteract)])) }
        } else if path.hasSuffix("/messages") && request.httpMethod == "POST" {
            sends.append(try JSONDecoder().decode(JSONValue.self, from: request.httpBody!))
            revision += 1
            data = Data(#"{"id":"submitted","conversation_id":"chat","sender":{"type":"user","id":"viewer"},"sender_user_id":"viewer","sender_type":"user","content":"安排阅读","attachments":[],"permission_requests":[],"delivery_status":"pending","created_at":"now"}"#.utf8)
        } else if path.hasSuffix("/messages") {
            data = Data(#"{"items":[],"next_before_message_id":null}"#.utf8)
        } else if path.hasSuffix("/conversations/chat") {
            if !targetWritable { return (Data(#"{"detail":"No write permission"}"#.utf8), HTTPURLResponse(url: request.url!, statusCode: 403, httpVersion: nil, headerFields: nil)!) }
            data = Data(#"{"id":"chat","title":"Chat","participants":[],"direct_kind":null,"last_message_preview":null,"last_message_at":null,"participant_ids":["viewer"],"type":"direct","owner_id":"viewer","creator_id":"viewer","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"now","can_write":true}"#.utf8)
        } else if path.contains("message-attempts") { status = 404 }
        return (data, HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
    }
}
