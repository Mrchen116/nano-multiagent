import SwiftUI
import UIKit
import XCTest
@testable import NanoIM

/// Native SwiftUI + UIHostingController rendering & lifecycle tests for `ThreadView` structured cache
/// (memory LRU + GRDB v13 disk cache), uncached stable loading, offline read-only display, reconnect
/// recovery, and reading-position preservation — strictly credential-free via local in-memory transport.
@MainActor
final class ThreadViewCacheRenderingTests: XCTestCase {
    private var rootDir: URL!
    private let origin = URL(string: "https://im.example.test")!
    private let user = AuthUser(
        id: "user",
        username: "user",
        display_name: "J",
        owner_id: "user",
        locale: "en",
        membership_status: "active",
        is_company_admin: false,
        owned_node_ids: [],
        created_at: "2026-11-01T00:00:00Z"
    )
    private var activeWindow: UIWindow?
    private var activeHost: UIHostingController<AnyView>?

    override func setUp() async throws {
        rootDir = FileManager.default.temporaryDirectory.appendingPathComponent("thread-view-cache-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: rootDir, withIntermediateDirectories: true)
    }

    override func tearDown() async throws {
        // Dismantle SwiftUI view tree cleanly before deallocating the hosting controller
        // so ComposerTextView.dismantleUIView runs outside GraphHost.invalidate().
        if let activeHost {
            activeHost.rootView = AnyView(EmptyView())
            activeHost.view.setNeedsLayout()
            activeHost.view.layoutIfNeeded()
            try? await Task.sleep(for: .milliseconds(50))
        }
        activeWindow?.isHidden = true
        activeWindow?.rootViewController = nil
        activeHost = nil
        activeWindow = nil
        try? await Task.sleep(for: .milliseconds(50))
        if let rootDir, FileManager.default.fileExists(atPath: rootDir.path) {
            try FileManager.default.removeItem(at: rootDir)
        }
    }

    // MARK: - 1. Uncached first-ever open -> styled root + stable loading + composer (no premature offline-empty)

    func testUncachedFirstOpenShowsStyledRootStableLoadingAndComposerWithoutOfflineEmptyFlash() async throws {
        let (store, transport) = try await makeStore(directory: rootDir)
        defer { store.stop() }
        let (convo, root, replies) = try makeRichFixture(conversationID: "c1", rootID: "r1")
        try await seedConversation(store, conversation: convo, root: root)
        // Simulate cold-start `.localOnly` connection state while the initial HTTP thread read is in flight.
        XCTAssertEqual(store.connection, .localOnly)

        let livePayload = try makeThreadPageData(root: root, replies: Array(replies.dropFirst()))
        await transport.hold("/im/v1/conversations/c1/threads/r1", result: .success(livePayload))

        let host = mountThreadView(store: store, conversation: convo, root: root)
        await transport.waitUntilHeld()
        await settleLayout(seconds: 0.25)

        // While uncached live load is actively in flight (even under `.localOnly`):
        // - styled root message and bottom composer MUST be present,
        // - stable loading indicator MUST be shown,
        // - premature "No replies have been saved on this device." MUST NOT appear.
        maybeSaveSnapshot(host.view, name: "unit-01-uncached-loading")
        let composerBefore = try XCTUnwrap(findTextView(in: host.view), "Bottom composer should be mounted on Frame 0")
        let composerFrameBefore = composerBefore.convert(composerBefore.bounds, to: host.view)
        XCTAssertTrue(hasVisibleLoadingIndicator(in: host.view),
                      "Expected visible loading spinner during uncached load")
        let scrollBefore = try XCTUnwrap(findPrimaryScrollView(in: host.view))
        let contentHeightLoading = scrollBefore.contentSize.height

        // Release live response -> live replies appear in place and composer stays stable.
        await transport.release()
        let settled = await waitUntil(timeout: 3.0) {
            !self.hasVisibleLoadingIndicator(in: host.view)
                && scrollBefore.contentSize.height > contentHeightLoading + 150
        }
        XCTAssertTrue(settled, "Loading spinner should clear once live replies arrive")
        await settleLayout(seconds: 0.3)
        maybeSaveSnapshot(host.view, name: "unit-02-uncached-live")
        XCTAssertGreaterThan(scrollBefore.contentSize.height, contentHeightLoading + 150,
                             "Scroll content height must expand with the 5 live replies")
        let composerAfter = try XCTUnwrap(findTextView(in: host.view))
        let composerFrameAfter = composerAfter.convert(composerAfter.bounds, to: host.view)
        XCTAssertEqual(composerFrameBefore.minY, composerFrameAfter.minY, accuracy: 2.0,
                       "Composer must not jump vertically when live load completes")
    }

    // MARK: - 2. In-memory LRU hit -> immediate structured render before network + zero side effects + 0-teardown

    func testInMemoryCacheRendersStructuredMessagesImmediatelyWithoutNetworkOrSideEffects() async throws {
        let (store, transport) = try await makeStore(directory: rootDir)
        defer { store.stop() }
        let (convo, root, replies) = try makeRichFixture(conversationID: "c1", rootID: "r1")
        try await seedConversation(store, conversation: convo, root: root)

        if let repo = store.repository {
            try await repo.cacheTaskCards([try makeTaskCardSummary()])
        }
        let livePayload = try makeThreadPageData(root: root, replies: replies)
        await transport.setThreadResponse(livePayload)
        _ = try await store.threads.readThreadPage(conversationID: "c1", rootID: "r1")
        XCTAssertNotNil(store.threads.inMemoryThreadWindow(conversationID: "c1", rootID: "r1"))

        // Re-enter the thread while the network request is held mid-flight.
        await transport.resetRecordedRequests()
        await transport.hold("/im/v1/conversations/c1/threads/r1", result: .success(livePayload))

        let host = mountThreadView(store: store, conversation: convo, root: root)
        await transport.waitUntilHeld()
        await settleLayout(seconds: 0.25)

        // Cached structured messages MUST render immediately while HTTP is still held:
        maybeSaveSnapshot(host.view, name: "unit-03-mem-cached")
        XCTAssertFalse(hasVisibleLoadingIndicator(in: host.view), "Must not show loading spinner when in-memory cache hits")

        // Unconfirmed cached view MUST NOT fire markRead or /interaction-state!
        let pathsBeforeConfirm = await transport.recordedPaths()
        XCTAssertFalse(pathsBeforeConfirm.contains(where: { $0.hasSuffix("/read") }),
                       "Must not mark thread read before server confirmation: \(pathsBeforeConfirm)")
        XCTAssertFalse(pathsBeforeConfirm.contains(where: { $0.contains("/interaction-state") }),
                       "Must not fetch /interaction-state before server confirmation: \(pathsBeforeConfirm)")

        let scrollBefore = try XCTUnwrap(findPrimaryScrollView(in: host.view))
        let scrollIdentityBefore = ObjectIdentifier(scrollBefore)
        XCTAssertGreaterThan(scrollBefore.contentSize.height, 700,
                             "In-memory structured cache must immediately lay out full reply bubbles before network responds")
        let composerBefore = try XCTUnwrap(findTextView(in: host.view))
        let composerYBefore = composerBefore.convert(composerBefore.bounds, to: host.view).minY

        // Release live response -> upgrades in place with SAME UIScrollView instance & stable composer!
        await transport.release()
        await settleLayout(seconds: 0.35)
        maybeSaveSnapshot(host.view, name: "unit-04-mem-after-live")

        let scrollAfter = try XCTUnwrap(findPrimaryScrollView(in: host.view))
        XCTAssertEqual(ObjectIdentifier(scrollAfter), scrollIdentityBefore,
                       "Cached -> live reconciliation must NOT tear down and rebuild the ScrollView")
        let composerAfter = try XCTUnwrap(findTextView(in: host.view))
        let composerYAfter = composerAfter.convert(composerAfter.bounds, to: host.view).minY
        XCTAssertEqual(composerYBefore, composerYAfter, accuracy: 2.0,
                       "Composer must remain vertically anchored across cached -> live transition")
    }

    // MARK: - 3. Cold-start disk v13 SQLite hit while online -> immediate structured rich render + preserved scroll position

    func testColdStartDiskV13CacheRendersRichStructureImmediatelyAndPreservesScrollViewAcrossLiveSync() async throws {
        // Phase A: Prime v13 SQLite + task_card_cache using first store instance, then discard it (cold restart).
        let (convo, root, replies) = try makeRichFixture(conversationID: "c1", rootID: "r1")
        let livePayload = try makeThreadPageData(root: root, replies: replies)
        do {
            let (primingStore, primingTransport) = try await makeStore(directory: rootDir)
            try await seedConversation(primingStore, conversation: convo, root: root)
            if let repo = primingStore.repository {
                try await repo.cacheTaskCards([try makeTaskCardSummary()])
            }
            await primingTransport.setThreadResponse(livePayload)
            _ = try await primingStore.threads.readThreadPage(conversationID: "c1", rootID: "r1")
            primingStore.stop()
        }

        // Phase B: Cold-start brand-new ChatStore bound to the same SQLite partition (empty in-memory LRU).
        let (coldStore, coldTransport) = try await makeStore(directory: rootDir)
        defer { coldStore.stop() }
        await coldStore.loadSeed()
        XCTAssertNil(coldStore.threads.inMemoryThreadWindow(conversationID: "c1", rootID: "r1"),
                     "Cold launch must start with empty in-memory LRU")

        await coldTransport.hold("/im/v1/conversations/c1/threads/r1", result: .success(livePayload))

        let host = mountThreadView(store: coldStore, conversation: convo, root: root)
        await coldTransport.waitUntilHeld()
        let diskPainted = await waitUntil(timeout: 3.0) {
            guard let sv = self.findPrimaryScrollView(in: host.view) else { return false }
            return !self.hasVisibleLoadingIndicator(in: host.view) && sv.contentSize.height > 700
        }
        XCTAssertTrue(diskPainted, "Cold-start online open MUST paint v13 SQLite cache immediately while HTTP is in flight")
        XCTAssertFalse(hasVisibleLoadingIndicator(in: host.view), "Must not show loading spinner once v13 disk cache loads")
        // Disk cache read should also warm the in-memory LRU immediately.
        let warmed = try XCTUnwrap(coldStore.threads.inMemoryThreadWindow(conversationID: "c1", rootID: "r1"))
        XCTAssertEqual(warmed.replies.count, 5)
        XCTAssertEqual(warmed.replies.first?.interactive_summary?.title, "PA 怎么管理设置")
        XCTAssertEqual(warmed.replies.first?.attachments.map(\.file_name), ["feat-995-spec.md", "feat-995-design.md"])
        XCTAssertEqual(warmed.replies.first?.task_cards, [TaskCardRef(graph_id: "g1", node_id: "n1")])
        XCTAssertEqual(warmed.replies[1].reply_to?.message_id, "reply-1")

        // Scroll up toward the top rich reply while HTTP is still in flight to verify visual structure & UIScrollView stability.
        let scrollView = try XCTUnwrap(findPrimaryScrollView(in: host.view))
        let scrollIdentityBefore = ObjectIdentifier(scrollView)
        scrollView.setContentOffset(CGPoint(x: 0, y: max(0, -scrollView.adjustedContentInset.top) + 180), animated: false)
        scrollView.layoutIfNeeded()
        await settleLayout(seconds: 0.35)
        maybeSaveSnapshot(host.view, name: "unit-05-cold-disk-rich")

        // Release live HTTP response -> verify same UIScrollView survived (zero LazyVStack teardown).
        await coldTransport.release()
        await settleLayout(seconds: 0.45)
        maybeSaveSnapshot(host.view, name: "unit-06-cold-disk-after-live")

        let scrollAfter = try XCTUnwrap(findPrimaryScrollView(in: host.view))
        XCTAssertEqual(ObjectIdentifier(scrollAfter), scrollIdentityBefore,
                       "ScrollView identity must be preserved across disk-cache -> live upgrade")
    }

    // MARK: - 4. Cold-start OFFLINE disk v13 cache -> calm read-only, zero error banner, auto-recovers online

    func testOfflineDiskCacheSuppressesErrorBannerShowsOfflineCardHintAndRecoversOnline() async throws {
        let (convo, root, replies) = try makeRichFixture(conversationID: "c1", rootID: "r1")
        let livePayload = try makeThreadPageData(root: root, replies: replies)
        do {
            let (primingStore, primingTransport) = try await makeStore(directory: rootDir)
            try await seedConversation(primingStore, conversation: convo, root: root)
            if let repo = primingStore.repository {
                try await repo.cacheTaskCards([try makeTaskCardSummary()])
            }
            await primingTransport.setThreadResponse(livePayload)
            _ = try await primingStore.threads.readThreadPage(conversationID: "c1", rootID: "r1")
            primingStore.stop()
        }

        let (offlineStore, offlineTransport) = try await makeStore(directory: rootDir)
        defer { offlineStore.stop() }
        await offlineStore.loadSeed()
        await offlineTransport.setThreadFailure(URLError(.notConnectedToInternet))

        let host = mountThreadView(store: offlineStore, conversation: convo, root: root)
        let offlinePainted = await waitUntil(timeout: 10) {
            guard await offlineTransport.didFailThreadRead else { return false }
            guard let sv = self.findPrimaryScrollView(in: host.view) else { return false }
            return !self.hasVisibleLoadingIndicator(in: host.view) && sv.contentSize.height > 700
        }
        guard offlinePainted else {
            return XCTFail("Expected a failed initial read and visible disk-cached replies")
        }
        XCTAssertEqual(offlineStore.connection, .localOnly)

        // Scroll to top to inspect cached OpenUI placeholder & verify no red top Retry/Error banner pushes scroll down.
        let scrollView = try XCTUnwrap(findPrimaryScrollView(in: host.view))
        let scrollTopY = scrollView.convert(scrollView.bounds, to: host.view).minY
        XCTAssertLessThan(scrollTopY, 120, "Offline cached thread must suppress top ErrorNotice banner so timeline is not pushed down")
        scrollView.setContentOffset(CGPoint(x: 0, y: max(0, -scrollView.adjustedContentInset.top) + 180), animated: false)
        scrollView.layoutIfNeeded()
        maybeSaveSnapshot(host.view, name: "unit-07-offline-disk-rich")

        let offlinePaths = await offlineTransport.recordedPaths()
        XCTAssertFalse(offlinePaths.contains(where: { $0.contains("/interaction-state") }),
                       "Offline cached view must never call /interaction-state")
        XCTAssertFalse(offlinePaths.contains(where: { $0.hasSuffix("/read") }),
                       "Offline cached view must never call markRead")

        try await prepareFreshThread(offlineTransport, root: root, replies: replies)
        await offlineTransport.setThreadFailure(nil)
        offlineStore.connection = .online
        await assertRefreshed(offlineStore, transport: offlineTransport)
    }

    // MARK: - 5. Uncached OFFLINE -> loading spinner while in flight, then explicit empty hint after failure

    func testUncachedOfflineShowsLoadingWhileInFlightThenExplicitOfflineEmptyHint() async throws {
        let (store, transport) = try await makeStore(directory: rootDir)
        defer { store.stop() }
        let (convo, root, _) = try makeRichFixture(conversationID: "c1", rootID: "r1")
        try await seedConversation(store, conversation: convo, root: root)

        await transport.hold("/im/v1/conversations/c1/threads/r1", result: .failure(URLError(.notConnectedToInternet)))

        let host = mountThreadView(store: store, conversation: convo, root: root)
        await transport.waitUntilHeld()
        await settleLayout(seconds: 0.25)

        XCTAssertTrue(hasVisibleLoadingIndicator(in: host.view), "In-flight uncached request must show loading spinner first")

        await transport.release()
        let cleared = await waitUntil(timeout: 3.0) {
            guard let sv = self.findPrimaryScrollView(in: host.view) else { return false }
            let scrollTopY = sv.convert(sv.bounds, to: host.view).minY
            return !self.hasVisibleLoadingIndicator(in: host.view) && scrollTopY > 150
        }
        await settleLayout(seconds: 0.25)
        maybeSaveSnapshot(host.view, name: "unit-08-uncached-offline-empty")
        XCTAssertTrue(cleared, "Loading spinner must clear once failure settles and error/offline-empty state takes over")
    }

    // MARK: - 6. Online URLError surfaces Retry & deferred reconnect triggers refresh after in-flight failure

    func testOnlineTransientFailureSurfacesRetry() async throws {
        let (convo, root, replies) = try makeRichFixture(conversationID: "c1", rootID: "r1")
        let livePayload = try makeThreadPageData(root: root, replies: replies)
        let (store, transport) = try await makeStore(directory: rootDir)
        defer { store.stop() }
        try await seedConversation(store, conversation: convo, root: root)
        await transport.setThreadResponse(livePayload)
        _ = try await store.threads.readThreadPage(conversationID: "c1", rootID: "r1")

        // While `.online`, a finished URLError(.timedOut) must NOT permanently hide the Retry banner.
        store.connection = .online
        await transport.setThreadFailure(URLError(.timedOut))
        let host = mountThreadView(store: store, conversation: convo, root: root)
        let retryVisible = await waitUntil(timeout: 3.0) {
            guard let sv = self.findPrimaryScrollView(in: host.view) else { return false }
            return sv.convert(sv.bounds, to: host.view).minY > 140
        }
        XCTAssertTrue(retryVisible, "Finished online URLError on cached thread must surface Retry banner instead of silent dead end")
    }

    func testReconnectWhileThreadReadIsInFlightRefreshesAfterFailure() async throws {
        let (convo, root, replies) = try makeRichFixture(conversationID: "c1", rootID: "r1")
        let (store, transport) = try await makeStore(directory: rootDir)
        defer { store.stop() }
        try await seedConversation(store, conversation: convo, root: root)
        await transport.setThreadResponse(try makeThreadPageData(root: root, replies: replies))
        _ = try await store.threads.readThreadPage(conversationID: "c1", rootID: "r1")
        try await prepareFreshThread(transport, root: root, replies: replies)
        await transport.hold(threadPath, result: .failure(URLError(.timedOut)))

        var observedOnline = false
        _ = mountThreadView(store: store, conversation: convo, root: root) { observedOnline = true }
        let held = await waitUntil(timeout: 10) { await transport.isHoldingRequest }
        guard held else { return XCTFail("Initial thread read was never held") }
        XCTAssertEqual(store.connection, .localOnly)
        store.connection = .online
        // Keep the original read in flight through the SwiftUI update, not just the store assignment.
        let observed = await waitUntil(timeout: 10) { observedOnline }
        let prior = await transport.recordedPaths().filter { $0 == self.threadPath }
        await transport.release()
        XCTAssertTrue(observed, "SwiftUI did not observe reconnection during the pending read")
        XCTAssertEqual(prior.count, 1, "Reconnect must not start a parallel read")
        await assertRefreshed(store, transport: transport, expectedReads: 2)
    }

    private let threadPath = "/im/v1/conversations/c1/threads/r1"
    private let freshContent = "Reply updated while offline"

    private func prepareFreshThread(_ transport: ThreadViewStubTransport, root: ChatMessage, replies: [ChatMessage]) async throws {
        var updated = replies
        updated[updated.count - 1].content = freshContent
        await transport.setThreadResponse(try makeThreadPageData(root: root, replies: updated))
        await transport.resetRecordedRequests()
    }

    private func assertRefreshed(_ store: ChatStore, transport: ThreadViewStubTransport, expectedReads: Int = 1,
                                 file: StaticString = #filePath, line: UInt = #line) async {
        let applied = await waitUntil(timeout: 10) {
            store.threads.inMemoryThreadWindow(conversationID: "c1", rootID: "r1")?.replies.last?.content == self.freshContent
        }
        let reads = await transport.recordedPaths().filter { $0 == self.threadPath }
        XCTAssertEqual(reads.count, expectedReads, "Unexpected thread request count after reconnect", file: file, line: line)
        XCTAssertTrue(applied, "The refreshed reply never reached the thread cache", file: file, line: line)
    }

    // MARK: - 7. Viewport shrink (keyboard/composer resize) keeps tail pinned

    func testViewportShrinkWhileFollowingTailKeepsLatestRepliesPinned() async throws {
        let (store, transport) = try await makeStore(directory: rootDir)
        defer { store.stop() }
        let (convo, root, replies) = try makeRichFixture(conversationID: "c1", rootID: "r1")
        try await seedConversation(store, conversation: convo, root: root)
        store.connection = .online

        // Build enough plain replies to overflow the 852pt viewport cleanly.
        let extraReplies = (0..<6).map { i in
            ChatMessage(
                id: "reply-pad-\(i)",
                conversation_id: "c1",
                sender: replies[1].sender,
                sender_user_id: "agent-zen",
                sender_type: "agent",
                content: "第 \(i + 1) 条较长的话题回复内容，用于确保话题列表超过视口高度以验证键盘弹出或输入框变高时仍紧贴最新回复底部。",
                attachments: [],
                delivery_status: "completed",
                created_at: "2026-11-01T00:0\(i + 2):00Z",
                thread_root_message_id: "r1"
            )
        }
        let livePayload = try makeThreadPageData(root: root, replies: Array(replies.dropFirst()) + extraReplies)
        await transport.setThreadResponse(livePayload)

        let host = mountThreadView(store: store, conversation: convo, root: root)
        let loaded = await waitUntil(timeout: 3.0) {
            guard let sv = self.findPrimaryScrollView(in: host.view) else { return false }
            return sv.contentSize.height > sv.bounds.height + 100
        }
        XCTAssertTrue(loaded, "Expected overflowing thread timeline")
        await settleLayout(seconds: 0.25)

        let sv = try XCTUnwrap(findPrimaryScrollView(in: host.view))
        // Shrink viewport height (simulating keyboard appearance / multiline composer growth).
        activeWindow?.frame = CGRect(x: 0, y: 0, width: 393, height: 560)
        host.view.frame = CGRect(x: 0, y: 0, width: 393, height: 560)
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()

        let stayedPinned = await waitUntil(timeout: 2.0) {
            let maxOffsetY = sv.contentSize.height + sv.adjustedContentInset.bottom - sv.bounds.height
            return maxOffsetY - sv.contentOffset.y < 60
        }
        XCTAssertTrue(stayedPinned, "Shrinking viewport height while following tail must keep the latest reply pinned at the bottom")
    }

    // MARK: - 8. CachedThreadMessage round-trips stickers, reply stickers, batch annotations, and copyable text (V2, V3, #15-iOS)

    func testCachedThreadMessageRoundTripsStickersReplyStickersBatchAnnotationsAndCopyText() async throws {
        let (convo, root, _) = try makeRichFixture(conversationID: "c1", rootID: "r1")
        let slacking = MessageSticker(pack_id: DefaultEmojiCatalog.defaultStickerPackID, sticker_id: "slacking")
        let overtime = MessageSticker(pack_id: DefaultEmojiCatalog.defaultStickerPackID, sticker_id: "overtime")

        let stickerReply = ChatMessage(
            id: "reply-sticker",
            conversation_id: "c1",
            sender: ActorRef(type: "user", id: "user", display_name: "J", user_id: "user"),
            sender_user_id: "user",
            sender_type: "user",
            content: "",
            sticker: slacking,
            attachments: [],
            delivery_status: "completed",
            created_at: "2026-11-01T00:01:00Z",
            thread_root_message_id: "r1"
        )

        let exactEmojiQuote = String(repeating: "汉", count: 1198) + "😀"
        let quoteStickerReply = ChatMessage(
            id: "reply-quote-sticker",
            conversation_id: "c1",
            sender: ActorRef(type: "agent", id: "zen-pa", display_name: "禅", user_id: "u_zen"),
            sender_user_id: "u_zen",
            sender_type: "agent",
            content: "收到表情与摘录引用",
            sticker: overtime,
            attachments: [],
            delivery_status: "completed",
            created_at: "2026-11-01T00:02:00Z",
            reply_to: ChatReply(
                message_id: "reply-sticker",
                sender: stickerReply.sender,
                content: "",
                attachments: [],
                quoted_text: exactEmojiQuote,
                sticker: slacking
            ),
            thread_root_message_id: "r1"
        )

        let batchAnnotations = [
            ChatAttachmentAnnotationBatchItem(
                attachment_message_id: "r1",
                attachment_url: "/im/v1/uploads/spec",
                file_name: "ios-client.md",
                content_type: "text/markdown",
                anchor: .object([
                    "kind": .string("lines"),
                    "start": .number(55),
                    "end": .number(55),
                    "quote": .string("CachedThreadMessage"),
                ]),
                comment: "离线话题缓存必须保留贴纸与批量批注"
            ),
            ChatAttachmentAnnotationBatchItem(
                attachment_message_id: "r1",
                attachment_url: "/im/v1/uploads/spec",
                file_name: "ios-client.md",
                content_type: "text/markdown",
                anchor: nil,
                comment: "话题复制正文也必须输出带文件名的可读文本"
            ),
        ]
        let batchReply = ChatMessage(
            id: "reply-batch",
            conversation_id: "c1",
            sender: ActorRef(type: "user", id: "user", display_name: "J", user_id: "user"),
            sender_user_id: "user",
            sender_type: "user",
            content: "",
            attachments: [],
            delivery_status: "completed",
            created_at: "2026-11-01T00:03:00Z",
            attachment_annotations: batchAnnotations,
            thread_root_message_id: "r1"
        )

        let livePayload = try makeThreadPageData(root: root, replies: [stickerReply, quoteStickerReply, batchReply])
        do {
            let (primingStore, primingTransport) = try await makeStore(directory: rootDir)
            try await seedConversation(primingStore, conversation: convo, root: root)
            await primingTransport.setThreadResponse(livePayload)
            _ = try await primingStore.threads.readThreadPage(conversationID: "c1", rootID: "r1")
            primingStore.stop()
        }

        // Cold-start offline and verify v13 SQLite cache restores sticker, reply_to.sticker, UTF-16-safe quoted_text, and attachment_annotations.
        let (offlineStore, offlineTransport) = try await makeStore(directory: rootDir)
        defer { offlineStore.stop() }
        await offlineStore.loadSeed()
        await offlineTransport.setThreadFailure(URLError(.notConnectedToInternet))

        let loadedCached = await offlineStore.threads.cachedThreadWindow(conversationID: "c1", rootID: "r1")
        let cached = try XCTUnwrap(loadedCached)
        XCTAssertEqual(cached.replies.count, 3)

        let restoredStickerMsg = cached.replies[0].toDisplayMessage()
        XCTAssertEqual(restoredStickerMsg.sticker, slacking)
        XCTAssertEqual(restoredStickerMsg.copyableBodyText(participants: convo.participants),
                       DefaultEmojiCatalog.shared.formatStickerPreview(slacking))

        let restoredQuoteMsg = cached.replies[1].toDisplayMessage()
        XCTAssertEqual(restoredQuoteMsg.sticker, overtime)
        XCTAssertEqual(restoredQuoteMsg.reply_to?.sticker, slacking)
        XCTAssertEqual(restoredQuoteMsg.reply_to?.quoted_text, exactEmojiQuote)

        // Direct CachedThreadMessage sanitization also clamps 1199 CJK + 😀 (1201 UTF-16 units) to <= 1200 UTF-16 units without splitting emoji.
        var localOversized = quoteStickerReply
        localOversized.reply_to?.quoted_text = String(repeating: "汉", count: 1199) + "😀"
        let sanitizedLocal = try XCTUnwrap(CachedThreadMessage(reply: localOversized)).toDisplayMessage()
        XCTAssertEqual(sanitizedLocal.reply_to?.sticker, slacking)
        XCTAssertEqual(sanitizedLocal.reply_to?.quoted_text, String(repeating: "汉", count: 1199))
        XCTAssertLessThanOrEqual(sanitizedLocal.reply_to?.quoted_text?.utf16.count ?? 0, 1200)

        let restoredBatchMsg = cached.replies[2].toDisplayMessage()
        XCTAssertEqual(restoredBatchMsg.attachment_annotations, batchAnnotations)
        let batchCopy = try XCTUnwrap(restoredBatchMsg.copyableBodyText(participants: convo.participants))
        XCTAssertEqual(
            batchCopy,
            "re: ios-client.md\n“CachedThreadMessage”\n离线话题缓存必须保留贴纸与批量批注\n\nre: ios-client.md\n话题复制正文也必须输出带文件名的可读文本"
        )
        let batchAvailableReply = try XCTUnwrap(restoredBatchMsg.availableReply)
        XCTAssertTrue(batchAvailableReply.content.contains("re: ios-client.md (2): 离线话题缓存必须保留贴纸与批量批注"))

        // Pure attachment-only message with empty content, no sticker, and no batch annotations has nil copyableBodyText.
        let attachmentOnly = ChatMessage(
            id: "reply-att",
            conversation_id: "c1",
            sender: stickerReply.sender,
            sender_user_id: "user",
            sender_type: "user",
            content: "",
            attachments: [ChatAttachment(url: "/im/v1/uploads/1", content_type: "application/pdf", file_name: "a.pdf")],
            delivery_status: "completed",
            created_at: "2026-11-01T00:04:00Z",
            thread_root_message_id: "r1"
        )
        XCTAssertNil(attachmentOnly.copyableBodyText(participants: convo.participants))

        // Historical cached payloads encoded before sticker / attachment_annotations existed still decode cleanly.
        let legacyJSON = Data("""
            {
              "id": "legacy-1",
              "conversation_id": "c1",
              "thread_root_message_id": "r1",
              "sender": {"type":"user","id":"user","user_id":"user","display_name":"J"},
              "sender_user_id": "user",
              "sender_type": "user",
              "content": "legacy cached text",
              "attachments": [],
              "delivery_status": "completed",
              "created_at": "2026-11-01T00:00:10Z"
            }
            """.utf8)
        let decodedLegacy = try JSONDecoder().decode(CachedThreadMessage.self, from: legacyJSON)
        XCTAssertNil(decodedLegacy.sticker)
        XCTAssertNil(decodedLegacy.attachment_annotations)
        XCTAssertEqual(decodedLegacy.toDisplayMessage().content, "legacy cached text")

        // Mount ThreadView offline to verify non-empty visual layout with sticker & batch annotation bubbles.
        let host = mountThreadView(store: offlineStore, conversation: convo, root: root)
        let rendered = await waitUntil(timeout: 5.0) {
            guard await offlineTransport.didFailThreadRead,
                  let sv = self.findPrimaryScrollView(in: host.view) else { return false }
            return !self.hasVisibleLoadingIndicator(in: host.view) && sv.contentSize.height > 450
        }
        XCTAssertTrue(rendered, "Offline ThreadView must render cached sticker and batch annotation bubbles without blank state")
    }

    // MARK: - Helpers (100% synthetic local fixtures, zero real credentials)

    private func makeStore(directory: URL) async throws -> (ChatStore, ThreadViewStubTransport) {
        let partition = ChatPartition(origin: origin, userID: user.id)
        let pair = TokenPair(access_token: "synthetic-unit-test", refresh_token: "synthetic-unit-test", user: user)
        let transport = ThreadViewStubTransport(pair: try pair.responseFixture())
        let session = Session(
            baseURL: origin,
            transport: transport,
            credentials: DiscardingCredentials(),
            sendAttempts: SendAttemptStore(directory: directory.appendingPathComponent("legacy"))
        )
        _ = try await session.login(username: "user", password: "synthetic-unit-test")
        let client = IMClient(baseURL: origin, session: session)
        let controller = ChatStorageController(client: client, opener: { partition, location in
            try ChatRepository.open(partition, location: location, legacyAttemptRoot: directory.appendingPathComponent("legacy"))
        }) { _ in ChatStorageLocation.directory(directory.appendingPathComponent("partition", isDirectory: true)) }
        await controller.activate(partition)
        let store = ChatStore(client: client, user: user, controller: controller)
        return (store, transport)
    }

    private func seedConversation(_ store: ChatStore, conversation: Conversation, root: ChatMessage) async throws {
        let repo = try XCTUnwrap(store.repository)
        let ctx1 = try await repo.writeContext()
        _ = try await repo.applySnapshot([conversation], maxEventID: 1, snapshotSeq: ctx1.snapshotSeq + 1, write: ctx1)
        let ctx2 = try await repo.writeContext()
        _ = try await repo.applyPage(conversation.id, items: [TimelineItem(type: "message", message: root)], write: ctx2)
        await store.loadSeed()
    }

    private func makeRichFixture(conversationID: String, rootID: String) throws -> (Conversation, ChatMessage, [ChatMessage]) {
        let convo = try JSONDecoder().decode(Conversation.self, from: Data("""
            {
              "id": "\(conversationID)",
              "title": "禅",
              "participants": [
                {"type":"user","id":"user","user_id":"user","display_name":"J"},
                {"type":"agent","id":"zen-pa","user_id":"u_zen","display_name":"禅"}
              ],
              "participant_ids": ["user", "u_zen"],
              "type": "direct",
              "owner_id": "user",
              "creator_id": "user",
              "is_pinned": false,
              "is_muted": false,
              "unread_count": 0,
              "can_write": true,
              "created_at": "2026-11-01T00:00:00Z"
            }
            """.utf8))

        let root = try JSONDecoder().decode(ChatMessage.self, from: Data("""
            {
              "id": "\(rootID)",
              "conversation_id": "\(conversationID)",
              "sender": {"type":"user","id":"user","user_id":"user","display_name":"J"},
              "sender_user_id": "user",
              "sender_type": "user",
              "content": "帮我确认下 PA 管理电脑和助手设置的方案，工具怎么划分、权限边界怎么定？",
              "attachments": [],
              "delivery_status": "completed",
              "created_at": "2026-11-01T00:00:01Z",
              "thread": {"reply_count": 5}
            }
            """.utf8))

        let r1 = try JSONDecoder().decode(ChatMessage.self, from: Data("""
            {
              "id": "reply-1",
              "conversation_id": "\(conversationID)",
              "thread_root_message_id": "\(rootID)",
              "sender": {"type":"agent","id":"zen-pa","user_id":"u_zen","display_name":"禅"},
              "sender_user_id": "u_zen",
              "sender_type": "agent",
              "content": "设计评审已通过，最终只保留两个常驻工具域。有一个默认值请你确认：**电脑离线也允许改别名**。目前还没动产品代码。",
              "attachments": [
                {"url":"/im/v1/uploads/1","content_type":"text/markdown","file_name":"feat-995-spec.md"},
                {"url":"/im/v1/uploads/2","content_type":"text/markdown","file_name":"feat-995-design.md"}
              ],
              "interactive": {
                "format": "openui",
                "catalog_version": "nano-iui-1",
                "source": "root = Card([Title(\\"PA 怎么管理设置\\", \\"md\\"), Text(\\"两个常驻工具域\\")])"
              },
              "task_cards": [{"graph_id":"g1","node_id":"n1"}],
              "delivery_status": "completed",
              "created_at": "2026-11-01T00:01:00Z"
            }
            """.utf8))

        let r2 = try JSONDecoder().decode(ChatMessage.self, from: Data("""
            {
              "id": "reply-2",
              "conversation_id": "\(conversationID)",
              "thread_root_message_id": "\(rootID)",
              "sender": {"type":"user","id":"user","user_id":"user","display_name":"J"},
              "sender_user_id": "user",
              "sender_type": "user",
              "content": "就跟 Agents 管理一样，这些都需要用户明确要求才可以做。你大概简单跟我讲一下设计。",
              "reply_to": {
                "message_id": "reply-1",
                "sender": {"type":"agent","id":"zen-pa","user_id":"u_zen","display_name":"禅"},
                "content": "设计评审已通过，最终只保留两个常驻工具域。",
                "attachments": []
              },
              "attachments": [],
              "delivery_status": "completed",
              "created_at": "2026-11-01T00:02:00Z"
            }
            """.utf8))

        let r3 = try JSONDecoder().decode(ChatMessage.self, from: Data("""
            {
              "id": "reply-3",
              "conversation_id": "\(conversationID)",
              "thread_root_message_id": "\(rootID)",
              "sender": {"type":"agent","id":"zen-pa","user_id":"u_zen","display_name":"禅"},
              "sender_user_id": "u_zen",
              "sender_type": "agent",
              "content": "改设置这一点，设计就是你说的：你明确叫主 PA 做，它才做。Skill 是新增 `nano-node-management`，扩充 `nano-agent-management`。工具常驻让 PA 找得到，Skill 的详细操作说明需要时才读。还没开始写产品代码。",
              "attachments": [],
              "delivery_status": "completed",
              "created_at": "2026-11-01T00:03:00Z"
            }
            """.utf8))

        let r4 = try JSONDecoder().decode(ChatMessage.self, from: Data("""
            {
              "id": "reply-4",
              "conversation_id": "\(conversationID)",
              "thread_root_message_id": "\(rootID)",
              "sender": {"type":"user","id":"user","user_id":"user","display_name":"J"},
              "sender_user_id": "user",
              "sender_type": "user",
              "content": "OK，开始做吧",
              "attachments": [],
              "delivery_status": "completed",
              "created_at": "2026-11-01T00:04:00Z"
            }
            """.utf8))

        let r5 = try JSONDecoder().decode(ChatMessage.self, from: Data("""
            {
              "id": "reply-5",
              "conversation_id": "\(conversationID)",
              "thread_root_message_id": "\(rootID)",
              "sender": {"type":"agent","id":"zen-pa","user_id":"u_zen","display_name":"禅"},
              "sender_user_id": "u_zen",
              "sender_type": "agent",
              "content": "好，开始实施 feat-995。先把刚确认的权限边界写进设计：只响应你的明确管理请求，查状态不顺手改设置。然后做电脑管理和助手启停、重连。",
              "attachments": [],
              "delivery_status": "completed",
              "created_at": "2026-11-01T00:05:00Z"
            }
            """.utf8))

        return (convo, root, [r1, r2, r3, r4, r5])
    }

    private func makeTaskCardSummary() throws -> TaskCardNodeSummary {
        try JSONDecoder().decode(TaskCardNodeSummary.self, from: Data("""
            {
              "graph_id": "g1",
              "node_id": "n1",
              "root_node_id": "n1",
              "revision": 1,
              "title": "实施 feat-995：PA 电脑与助手设置管理",
              "root_title": "实施 feat-995：PA 电脑与助手设置管理",
              "mode": "dag",
              "status": "todo",
              "updated_at": "2026-11-01T00:01:00Z"
            }
            """.utf8))
    }

    private func makeThreadPageData(root: ChatMessage, replies: [ChatMessage]) throws -> Data {
        let items = try replies.map { try JSONSerialization.jsonObject(with: wireFixture(TimelineItem(type: "message", message: $0))) }
        let rootObj = try JSONSerialization.jsonObject(with: wireFixture(root))
        return try JSONSerialization.data(withJSONObject: [
            "root": rootObj,
            "items": items,
            "following": true,
            "next_before": NSNull(),
        ])
    }

    private func mountThreadView(store: ChatStore, conversation: Conversation, root: ChatMessage, onOnline: (() -> Void)? = nil) -> UIHostingController<AnyView> {
        activeHost?.rootView = AnyView(EmptyView())
        activeHost?.view.layoutIfNeeded()
        activeWindow?.isHidden = true
        activeWindow?.rootViewController = nil

        let view = NavigationStack {
            ThreadView(store: store, conversation: conversation, root: root, targetReply: nil, openChat: { _ in })
        }
        let content = onOnline.map { AnyView(view.modifier(OnlineObserver(store: store, action: $0))) } ?? AnyView(view)
        let host = UIHostingController(rootView: content)
        let window: UIWindow
        if let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first {
            window = UIWindow(windowScene: scene)
        } else {
            window = UIWindow(frame: CGRect(x: 0, y: 0, width: 393, height: 852))
        }
        window.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
        window.rootViewController = host
        window.makeKeyAndVisible()
        host.view.frame = window.bounds
        host.view.setNeedsLayout()
        host.view.layoutIfNeeded()
        activeHost = host
        activeWindow = window
        return host
    }

    private func maybeSaveSnapshot(_ view: UIView, name: String) {
        guard let dir = ProcessInfo.processInfo.environment["NANO_THREAD_SNAPSHOT_DIR"], !dir.isEmpty else { return }
        let renderer = UIGraphicsImageRenderer(bounds: view.bounds)
        let image = renderer.image { _ in
            view.drawHierarchy(in: view.bounds, afterScreenUpdates: true)
        }
        if let data = image.pngData() {
            let url = URL(fileURLWithPath: dir).appendingPathComponent("\(name).png")
            try? data.write(to: url)
        }
    }

    private func settleLayout(seconds: TimeInterval) async {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end {
            try? await Task.sleep(for: .milliseconds(25))
            activeWindow?.layoutIfNeeded()
        }
        activeWindow?.layoutIfNeeded()
    }

    private func waitUntil(timeout: TimeInterval, predicate: @escaping () async -> Bool) async -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            try? await Task.sleep(for: .milliseconds(25))
            activeWindow?.layoutIfNeeded()
            if await predicate() { return true }
        }
        return await predicate()
    }

    private func allSubviews(in root: UIView) -> [UIView] {
        var result: [UIView] = [root]
        for child in root.subviews {
            result.append(contentsOf: allSubviews(in: child))
        }
        return result
    }

    private func hasVisibleLoadingIndicator(in root: UIView) -> Bool {
        allSubviews(in: root).contains { view in
            guard let indicator = view as? UIActivityIndicatorView else { return false }
            guard indicator.isAnimating, indicator.window != nil, indicator.bounds.width > 0 else { return false }
            var current: UIView? = indicator
            while let node = current {
                if node.isHidden || node.alpha <= 0.01 { return false }
                if node === root { break }
                current = node.superview
            }
            let frameInRoot = indicator.convert(indicator.bounds, to: root)
            return root.bounds.intersects(frameInRoot)
        }
    }

    private func findTextView(in root: UIView) -> UITextView? {
        allSubviews(in: root).compactMap { $0 as? UITextView }.first(where: \.isEditable)
    }

    private func findPrimaryScrollView(in root: UIView) -> UIScrollView? {
        allSubviews(in: root)
            .compactMap { $0 as? UIScrollView }
            .filter { !($0 is UITextView) && $0.bounds.height > 200 }
            .max(by: { $0.bounds.height < $1.bounds.height })
    }
}

private struct OnlineObserver: ViewModifier {
    let store: ChatStore
    let action: () -> Void

    func body(content: Content) -> some View {
        content.onChange(of: store.connection.isOnline) { _, online in
            if online { action() }
        }
    }
}

private actor ThreadViewStubTransport: HTTPTransport {
    private let pair: Data
    private var threadResponse: Data?
    private var threadFailure: URLError?
    private(set) var didFailThreadRead = false
    var isHoldingRequest: Bool { heldContinuation != nil }
    private var heldPath: String?
    private var heldResult: Result<Data, Error>?
    private var heldContinuation: CheckedContinuation<Void, Never>?
    private var didHold = false
    private var waitingContinuation: CheckedContinuation<Void, Never>?
    private var requests: [String] = []

    init(pair: Data) { self.pair = pair }

    func setThreadResponse(_ data: Data?) { threadResponse = data }
    func setThreadFailure(_ error: URLError?) { threadFailure = error }
    func resetRecordedRequests() { requests.removeAll() }
    func recordedPaths() -> [String] { requests }

    func hold(_ path: String, result: Result<Data, Error>) {
        heldPath = path
        heldResult = result
        didHold = false
    }

    func waitUntilHeld() async {
        if didHold { return }
        await withCheckedContinuation { waitingContinuation = $0 }
    }

    func release() {
        heldContinuation?.resume()
        heldContinuation = nil
    }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let url = request.url!
        requests.append(url.path)
        if url.path.contains("/auth/") {
            return (pair, response(url, 200))
        }
        if url.path.hasSuffix("/commands") {
            return (Data(#"{"items":[]}"#.utf8), response(url, 200))
        }
        if url.path.hasSuffix("/interaction-state") {
            let draft = InteractionDraft(
                can_interact: true,
                read_only: false,
                superseded_by: nil,
                draft_revision: 1,
                updated_at: "2026-11-01T00:01:00Z",
                state: [:],
                submission_message_id: nil,
                fields: []
            )
            return (try wireFixture(draft), response(url, 200))
        }
        if url.path == "/im/v1/task-graphs/nodes" {
            return (Data("""
                {"items":[{"graph_id":"g1","node_id":"n1","root_node_id":"n1","revision":1,"title":"实施 feat-995：PA 电脑与助手设置管理","root_title":"实施 feat-995：PA 电脑与助手设置管理","mode":"dag","status":"todo","updated_at":"2026-11-01T00:01:00Z"}]}
                """.utf8), response(url, 200))
        }
        if heldPath == url.path, let result = heldResult {
            heldPath = nil
            heldResult = nil
            didHold = true
            waitingContinuation?.resume()
            waitingContinuation = nil
            await withCheckedContinuation { heldContinuation = $0 }
            switch result {
            case .success(let body): return (body, response(url, 200))
            case .failure(let error): throw error
            }
        }
        if url.path.contains("/threads/") {
            if let threadFailure {
                didFailThreadRead = true
                throw threadFailure
            }
            if let threadResponse { return (threadResponse, response(url, 200)) }
        }
        return (Data(#"{"items":[]}"#.utf8), response(url, 200))
    }

    private func response(_ url: URL, _ status: Int) -> HTTPURLResponse {
        HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: [:])!
    }
}
