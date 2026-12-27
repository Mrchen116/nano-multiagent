import CoreGraphics
import Foundation
import XCTest
@testable import NanoIM

@MainActor
final class ChatReceiptSemanticsTests: XCTestCase {
    private var attemptDirectory: URL!
    private let user = AuthUser(
        id: "user",
        username: "user",
        display_name: "User",
        owner_id: "user",
        locale: "en",
        membership_status: "active",
        is_company_admin: false,
        owned_node_ids: [],
        created_at: "2026-12-23T00:00:00Z"
    )

    override func setUpWithError() throws {
        attemptDirectory = FileManager.default.temporaryDirectory.appendingPathComponent("receipt-tests-\(UUID().uuidString)")
    }

    override func tearDownWithError() throws {
        if let dir = attemptDirectory, FileManager.default.fileExists(atPath: dir.path) {
            try FileManager.default.removeItem(at: dir)
        }
    }

    private func makeStore(transport: any HTTPTransport) async throws -> ChatStore {
        let session = Session(
            baseURL: URL(string: "https://im.example.test")!,
            transport: transport,
            credentials: DiscardingCredentials(),
            sendAttempts: SendAttemptStore(directory: attemptDirectory)
        )
        _ = try await session.login(username: "user", password: "test")
        return ChatStore(client: IMClient(baseURL: session.baseURL, session: session), user: user)
    }

    private func sampleConversationJSON(id: String = "chat", mainUnread: Int = 2, threadUnread: Int = 1) -> Data {
        Data("""
        {
          "id": "\(id)",
          "title": "Group",
          "participants": [],
          "participant_ids": ["user", "peer"],
          "type": "group",
          "owner_id": "user",
          "creator_id": "user",
          "is_pinned": false,
          "is_muted": false,
          "unread_count": \(mainUnread + threadUnread),
          "main_unread_count": \(mainUnread),
          "unread_thread_count": \(threadUnread),
          "created_at": "2026-12-23T00:00:00Z",
          "is_member": true,
          "can_write": true
        }
        """.utf8)
    }

    private func sampleMessage(
        id: String,
        senderUserID: String = "peer",
        avatarID: String? = nil,
        receiptsRequested: Bool? = true,
        threadRootID: String? = nil
    ) -> ChatMessage {
        ChatMessage(
            id: id,
            conversation_id: "chat",
            sender: ActorRef(avatar_id: avatarID, type: "user", id: senderUserID, display_name: "Peer"),
            sender_user_id: senderUserID,
            sender_type: "user",
            content: "hello \(id)",
            attachments: [],
            delivery_status: "sent",
            created_at: "2026-12-23T00:00:00Z",
            permission_requests: [],
            receipts_requested: receiptsRequested,
            thread_root_message_id: threadRootID
        )
    }

    func testSyncSnapshotDecodesPendingReceiptMessageIDs() throws {
        let withPending = Data(#"{"items":[],"max_event_id":42,"pending_receipt_message_ids":["m1","m2"]}"#.utf8)
        let decoded = try JSONDecoder().decode(SyncSnapshot.self, from: withPending)
        XCTAssertEqual(decoded.max_event_id, 42)
        XCTAssertEqual(decoded.pending_receipt_message_ids, ["m1", "m2"])

        let withoutPending = Data(#"{"items":[],"max_event_id":43}"#.utf8)
        let decodedLegacy = try JSONDecoder().decode(SyncSnapshot.self, from: withoutPending)
        XCTAssertNil(decodedLegacy.pending_receipt_message_ids)
    }

    func testReceiptRequestBodiesValidateAgainstNativeHTTPContracts() throws {
        var receiptsReq = URLRequest(url: URL(string: "https://im.example.test/im/v1/message-receipts")!)
        receiptsReq.httpMethod = "POST"
        let deliveryBody = try JSONEncoder().encode(MessageReceiptsRequestBody(message_ids: ["m1", "m2"]))
        try IMHTTPRoute.encode(.json(deliveryBody), into: &receiptsReq, operations: MessageReceiptsRequestBody.imRequests)

        var readReceiptsReq = URLRequest(url: URL(string: "https://im.example.test/im/v1/message-receipts")!)
        readReceiptsReq.httpMethod = "POST"
        let readBody = try JSONEncoder().encode(MessageReceiptsRequestBody(message_ids: [], read_message_ids: ["m3"]))
        try IMHTTPRoute.encode(.json(readBody), into: &readReceiptsReq, operations: MessageReceiptsRequestBody.imRequests)

        var markReadReq = URLRequest(url: URL(string: "https://im.example.test/im/v1/conversations/chat/read")!)
        markReadReq.httpMethod = "POST"
        let emptyReceipts = try JSONEncoder().encode(MarkConversationReadBody(last_read_message_id: "m10", receipt_message_ids: []))
        try IMHTTPRoute.encode(.json(emptyReceipts), into: &markReadReq, operations: MarkConversationReadBody.imRequests)
        let decodedMarkRead = try XCTUnwrap(JSONSerialization.jsonObject(with: markReadReq.httpBody!) as? [String: Any])
        XCTAssertEqual(decodedMarkRead["last_read_message_id"] as? String, "m10")
        XCTAssertEqual(decodedMarkRead["receipt_message_ids"] as? [String], [])
    }

    func testDeliveryAndReadQueuesRetryOn401And503AndDeduplicateConfirmedReads() async throws {
        let pair = try TokenPair(access_token: "test", refresh_token: "test", user: user).responseFixture()
        // Session transparently refreshes + retries once on a single 401; returning two consecutive 401s
        // surfaces APIError(status: 401) to ChatReadReceipts so we verify ChatReadReceipts' own 401 retry loop.
        let transport = ReceiptSemanticsTransport(pair: pair, receiptStatuses: [401, 401, 200, 401, 401, 503, 200])
        let store = try await makeStore(transport: transport)
        defer { store.resetProjection() }

        let sleepRecorder = SleepRecorder()
        store.receipts.retrySleep = { delay in
            await sleepRecorder.record(delay)
            try await Task.sleep(for: .milliseconds(5))
        }

        // Delivery retries on surfaced 401 and succeeds on retry.
        store.receipts.confirmMessageDelivery(["d1", "d1", ""], client: store.client)
        for _ in 0..<80 {
            if await transport.receiptRequests.count >= 3 { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        let deliveryReqs = await transport.receiptRequests
        XCTAssertEqual(deliveryReqs.count, 3)
        XCTAssertEqual(deliveryReqs[0].messageIDs, ["d1"])
        XCTAssertNil(deliveryReqs[0].readMessageIDs)
        XCTAssertEqual(deliveryReqs[2].messageIDs, ["d1"])

        // Read queue retries surfaced 401 -> 503 -> 200 with exponential backoff (1s, 2s), sends message_ids: [].
        store.receipts.confirmMessageRead(["r1", "r1", ""], client: store.client)
        for _ in 0..<100 {
            if store.receipts.confirmedRead.contains("r1") { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertTrue(store.receipts.confirmedRead.contains("r1"))
        let allReqs = await transport.receiptRequests
        XCTAssertEqual(allReqs.count, 7)
        for req in allReqs.dropFirst(3) {
            XCTAssertEqual(req.messageIDs, [])
            XCTAssertEqual(req.readMessageIDs, ["r1"])
        }
        let delays = await sleepRecorder.delays
        XCTAssertEqual(delays, [1.0, 1.0, 2.0])

        // Re-submitting confirmed ID does not issue another request.
        store.receipts.confirmMessageRead(["r1"], client: store.client)
        try await Task.sleep(for: .milliseconds(30))
        let countAfterDedupe = await transport.receiptRequests.count
        XCTAssertEqual(countAfterDedupe, 7)

        // reset() clears confirmedRead so a new session can re-confirm if needed.
        store.receipts.reset()
        XCTAssertTrue(store.receipts.confirmedRead.isEmpty)
    }

    func testReadQueueStopRetainsPendingAndReconnectFlushesAndPermanent403DoesNotConfirm() async throws {
        let pair = try TokenPair(access_token: "test", refresh_token: "test", user: user).responseFixture()
        let transport = ReceiptSemanticsTransport(pair: pair, receiptStatuses: [403, 503, 200])
        let store = try await makeStore(transport: transport)
        defer { store.resetProjection() }

        // Permanent 403 drops batch without marking confirmedRead.
        store.receipts.confirmMessageRead(["r-forbidden"], client: store.client)
        for _ in 0..<80 {
            if await transport.receiptRequests.count >= 1 { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        try await Task.sleep(for: .milliseconds(25))
        XCTAssertFalse(store.receipts.confirmedRead.contains("r-forbidden"))

        // Stop during backoff keeps pendingRead intact; reconnect flush (`confirmMessageRead([], ...)`) delivers it.
        let sleeping = expectation(description: "entered retry sleep")
        store.receipts.retrySleep = { _ in
            sleeping.fulfill()
            try await Task.sleep(for: .seconds(60))
        }
        store.receipts.confirmMessageRead(["r-resume"], client: store.client)
        await fulfillment(of: [sleeping], timeout: 5)
        store.receipts.stop()

        store.receipts.retrySleep = { _ in try await Task.sleep(for: .milliseconds(5)) }
        store.receipts.confirmMessageRead([], client: store.client)
        for _ in 0..<80 {
            if store.receipts.confirmedRead.contains("r-resume") { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertTrue(store.receipts.confirmedRead.contains("r-resume"))
    }

    func testMarkConversationAllReadPassesEmptyReceiptMessageIDsForMainAndThreads() async throws {
        let pair = try TokenPair(access_token: "test", refresh_token: "test", user: user).responseFixture()
        let convData = sampleConversationJSON(id: "chat", mainUnread: 2, threadUnread: 1)
        let conv = try JSONDecoder().decode(Conversation.self, from: convData)
        let clearedConv = sampleConversationJSON(id: "chat", mainUnread: 0, threadUnread: 0)
        let mainPage = try JSONSerialization.data(withJSONObject: [
            "items": [try JSONSerialization.jsonObject(with: try JSONEncoder().encode(TimelineItem(type: "message", message: sampleMessage(id: "m-main"))))],
            "next_before_message_id": NSNull(),
        ])
        let threadPage = try JSONEncoder().encode(ThreadPage(
            root: sampleMessage(id: "m-root"),
            following: true,
            items: [TimelineItem(type: "message", message: sampleMessage(id: "m-reply", threadRootID: "m-root"))],
            next_before: nil
        ))
        let unreadThreads = Data(#"{"unread_threads":[{"root_message_id":"m-root","unread_count":1,"root_created_at":"2026-12-23T00:00:00Z","latest_reply_at":"2026-12-23T00:01:00Z"}]}"#.utf8)

        let transport = ReceiptSemanticsTransport(
            pair: pair,
            conversationReadResponse: clearedConv,
            messagesResponse: mainPage,
            unreadThreadsResponse: unreadThreads,
            threadResponse: threadPage
        )
        let store = try await makeStore(transport: transport)
        defer { store.resetProjection() }
        store.inbox.projectList([conv])

        await store.readStatus.markConversationAllRead("chat")

        let readPayloads = await transport.readRequests
        XCTAssertEqual(readPayloads.count, 2)
        XCTAssertEqual(readPayloads[0].lastReadMessageID, "m-main")
        XCTAssertEqual(readPayloads[0].receiptMessageIDs, [])
        XCTAssertEqual(readPayloads[1].lastReadMessageID, "m-reply")
        XCTAssertEqual(readPayloads[1].receiptMessageIDs, [])
    }

    func testReceiptsChangedIncrementsThreadRevisionForTransientAndDurableWithoutThreadRoot() async throws {
        let pair = try TokenPair(access_token: "test", refresh_token: "test", user: user).responseFixture()
        let transport = ReceiptSemanticsTransport(pair: pair)
        let store = try await makeStore(transport: transport)
        defer { store.resetProjection() }
        store.selectedID = "chat"
        store.openThreadRoot = "root-1"

        let initialRevision = store.threadRevision
        // 1. Transient receipt hint (event_id == nil)
        let transient = UserEvent(
            op: "event",
            event_type: "message.receipts_changed",
            data: .object(["conversation_id": .string("chat"), "message_id": .string("m1")])
        )
        await store.consume(transient)
        XCTAssertEqual(store.threadRevision, initialRevision + 1)

        // 2. Durable receipt event (event_id != nil) without thread_root_message_id
        let durable = UserEvent(
            op: "event",
            event_type: "message.receipts_changed",
            event_id: 10,
            data: .object(["conversation_id": .string("chat"), "message_id": .string("m2")])
        )
        await store.consume(durable)
        XCTAssertEqual(store.threadRevision, initialRevision + 2)

        // 3. Different conversation does not bump threadRevision
        let otherChat = UserEvent(
            op: "event",
            event_type: "message.receipts_changed",
            event_id: 11,
            data: .object(["conversation_id": .string("other"), "message_id": .string("m3")])
        )
        await store.consume(otherChat)
        XCTAssertEqual(store.threadRevision, initialRevision + 2)
    }

    func testWSMessageCreatedConfirmsDeliveryEvenWhenNotInThreadNotifyUsersAndForExternalPeer() async throws {
        let pair = try TokenPair(access_token: "test", refresh_token: "test", user: user).responseFixture()
        let transport = ReceiptSemanticsTransport(pair: pair, receiptStatuses: [200, 200])
        let store = try await makeStore(transport: transport)
        defer { store.resetProjection() }

        // Thread reply where viewer is NOT in thread_notify_user_ids (shouldNotify == false)
        let unfollowedReply = Data("""
        {
          "op": "event",
          "event_type": "message.created",
          "event_id": 1,
          "data": {
            "conversation_id": "chat",
            "message_id": "m-thread-unfollowed",
            "sender_user_id": "peer",
            "sender_type": "user",
            "thread_root_message_id": "root-1",
            "thread_notify_user_ids": ["someone-else"],
            "receipts_requested": true
          }
        }
        """.utf8)
        await store.consume(try JSONDecoder().decode(UserEvent.self, from: unfollowedReply))

        // External bridged peer whose sender_user_id matches owner
        let externalPeer = Data("""
        {
          "op": "event",
          "event_type": "message.created",
          "event_id": 2,
          "data": {
            "conversation_id": "chat",
            "message_id": "m-external",
            "sender_user_id": "user",
            "sender_type": "user",
            "sender": {"type": "user", "id": "user", "avatar_id": "external:chat:wx_1"},
            "receipts_requested": true
          }
        }
        """.utf8)
        await store.consume(try JSONDecoder().decode(UserEvent.self, from: externalPeer))

        for _ in 0..<80 {
            let confirmed = Set(await transport.receiptRequests.flatMap(\.messageIDs))
            if confirmed.isSuperset(of: ["m-thread-unfollowed", "m-external"]) { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        let confirmed = Set(await transport.receiptRequests.flatMap(\.messageIDs))
        XCTAssertTrue(confirmed.contains("m-thread-unfollowed"))
        XCTAssertTrue(confirmed.contains("m-external"))
    }

    func testThreadPageAndContextReadsConfirmDeliveryForEligibleMessages() async throws {
        let pair = try TokenPair(access_token: "test", refresh_token: "test", user: user).responseFixture()
        let rootMsg = sampleMessage(id: "m-root", senderUserID: "peer", receiptsRequested: true)
        let replyPeer = sampleMessage(id: "m-reply-peer", senderUserID: "peer", receiptsRequested: true, threadRootID: "m-root")
        let replyExternal = sampleMessage(id: "m-reply-ext", senderUserID: "user", avatarID: "external:chat:u1", receiptsRequested: true, threadRootID: "m-root")
        let replyOwn = sampleMessage(id: "m-reply-own", senderUserID: "user", receiptsRequested: true, threadRootID: "m-root")
        let threadPage = try JSONEncoder().encode(ThreadPage(
            root: rootMsg,
            following: true,
            items: [replyPeer, replyExternal, replyOwn].map { TimelineItem(type: "message", message: $0) },
            next_before: nil
        ))

        let ctxMsg = sampleMessage(id: "m-ctx", senderUserID: "peer", receiptsRequested: true)
        let contextPayload = try JSONSerialization.data(withJSONObject: [
            "items": [try JSONSerialization.jsonObject(with: try JSONEncoder().encode(TimelineItem(type: "message", message: ctxMsg)))],
            "previous_cursor": NSNull(),
            "next_cursor": NSNull(),
            "execution_cleanup_revision": 0,
        ])

        let transport = ReceiptSemanticsTransport(
            pair: pair,
            receiptStatuses: [200, 200],
            threadResponse: threadPage,
            contextResponse: contextPayload
        )
        let store = try await makeStore(transport: transport)
        defer { store.resetProjection() }

        _ = try await store.threads.readThreadPage(conversationID: "chat", rootID: "m-root")
        _ = try await store.readMessageContext("chat", cursor: "m-ctx", direction: .around)

        for _ in 0..<80 {
            let confirmed = Set(await transport.receiptRequests.flatMap(\.messageIDs))
            if confirmed.isSuperset(of: ["m-root", "m-reply-peer", "m-reply-ext", "m-ctx"]) { break }
            try await Task.sleep(for: .milliseconds(10))
        }
        let confirmed = Set(await transport.receiptRequests.flatMap(\.messageIDs))
        XCTAssertEqual(confirmed, ["m-root", "m-reply-peer", "m-reply-ext", "m-ctx"])
    }

    func testVisibleReceiptTrackerClipsAboveBottomComposerAndFiltersRecipients() {
        let tracker = ChatVisibleReceiptTracker()
        var reported: [Set<String>] = []
        tracker.onVisibleIDsChanged = { reported.append($0) }

        // ScrollView spans y=100..800, composer covers y=700..800 -> effective visible y=100..700.
        tracker.updateViewport(CGRect(x: 0, y: 100, width: 390, height: 700))
        tracker.updateBottomInset(CGRect(x: 0, y: 700, width: 390, height: 100))

        // Row completely above viewport
        tracker.rowChanged("offscreen-top", frame: CGRect(x: 0, y: 0, width: 390, height: 80))
        // Row clearly inside visible area
        tracker.rowChanged("visible-1", frame: CGRect(x: 0, y: 500, width: 390, height: 80))
        // Row partially behind composer with only 20pt above composer (< 44pt threshold)
        tracker.rowChanged("behind-partial", frame: CGRect(x: 0, y: 680, width: 390, height: 80))
        // Row completely behind composer (y=750..810; even when composer shrinks to y=760, only 10pt < 44pt visible)
        tracker.rowChanged("behind-full", frame: CGRect(x: 0, y: 750, width: 390, height: 60))

        XCTAssertEqual(tracker.visibleIDs, ["visible-1"])

        // When composer shrinks (e.g. keyboard/draft closes to y=760), behind-partial (680..760 -> 80pt) becomes visible,
        // while behind-full (750..810 -> 10pt < 44pt) stays hidden.
        tracker.updateBottomInset(CGRect(x: 0, y: 760, width: 390, height: 40))
        XCTAssertEqual(tracker.visibleIDs, ["visible-1", "behind-partial"])
        XCTAssertFalse(reported.isEmpty)

        let messages = [
            sampleMessage(id: "visible-1", senderUserID: "peer", receiptsRequested: true),
            sampleMessage(id: "behind-partial", senderUserID: "user", receiptsRequested: true),
            sampleMessage(id: "behind-full", senderUserID: "peer", receiptsRequested: true),
        ]
        XCTAssertEqual(
            ChatVisibleReceiptTracker.receiptMessageIDs(visibleIDs: tracker.visibleIDs, in: messages, selfUserID: "user"),
            ["visible-1"]
        )
        XCTAssertEqual(
            ChatVisibleReceiptTracker.latestVisibleMessageID(visibleIDs: tracker.visibleIDs, in: messages),
            "behind-partial"
        )
    }

    func testMessageReceiptResolutionUsesAuthoritativeFetchedList() {
        let alice = MessageReceipt(recipient: nil, recipient_id: "u1", display_name: "Alice", status: .sent)
        let bob = MessageReceipt(recipient: nil, recipient_id: "u2", display_name: "Bob", status: .sent)
        let aliceRead = MessageReceipt(recipient: nil, recipient_id: "u1", display_name: "Alice", status: .read)
        let carol = MessageReceipt(recipient: nil, recipient_id: "u3", display_name: "Carol", status: .received)

        // Before fetch completes, falls back to cached.
        XCTAssertEqual(MessageReceiptResolution.resolve(cached: [alice, bob], fetched: nil).map(\.id), ["u1", "u2"])

        // After fetch completes, removed member Bob is dropped and newly added Carol is included.
        let resolved = MessageReceiptResolution.resolve(cached: [alice, bob], fetched: [aliceRead, carol])
        XCTAssertEqual(resolved.map(\.id), ["u1", "u3"])
        XCTAssertEqual(resolved.first?.status, .read)

        // Empty authoritative fetched list does not fall back to stale cached recipients.
        XCTAssertTrue(MessageReceiptResolution.resolve(cached: [alice], fetched: []).isEmpty)
    }
}

private actor SleepRecorder {
    var delays: [TimeInterval] = []
    func record(_ delay: TimeInterval) { delays.append(delay) }
}

private actor ReceiptSemanticsTransport: HTTPTransport {
    struct ReceiptRecord: Sendable {
        let messageIDs: [String]
        let readMessageIDs: [String]?
    }
    struct ReadRecord: Sendable {
        let path: String
        let lastReadMessageID: String?
        let receiptMessageIDs: [String]?
    }

    let pair: Data
    var receiptStatuses: [Int]
    let conversationReadResponse: Data?
    let messagesResponse: Data?
    let unreadThreadsResponse: Data?
    let threadResponse: Data?
    let contextResponse: Data?

    var receiptRequests: [ReceiptRecord] = []
    var readRequests: [ReadRecord] = []

    init(
        pair: Data,
        receiptStatuses: [Int] = [],
        conversationReadResponse: Data? = nil,
        messagesResponse: Data? = nil,
        unreadThreadsResponse: Data? = nil,
        threadResponse: Data? = nil,
        contextResponse: Data? = nil
    ) {
        self.pair = pair
        self.receiptStatuses = receiptStatuses
        self.conversationReadResponse = conversationReadResponse
        self.messagesResponse = messagesResponse
        self.unreadThreadsResponse = unreadThreadsResponse
        self.threadResponse = threadResponse
        self.contextResponse = contextResponse
    }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let url = request.url!
        func reply(_ status: Int, _ body: Data) -> (Data, HTTPURLResponse) {
            (body, HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: [:])!)
        }

        if url.path.contains("/auth/") {
            return reply(200, pair)
        }
        if url.path == "/im/v1/message-receipts" {
            let json = (try? JSONSerialization.jsonObject(with: request.httpBody ?? Data())) as? [String: Any]
            let msgIDs = json?["message_ids"] as? [String] ?? []
            let readIDs = json?["read_message_ids"] as? [String]
            receiptRequests.append(ReceiptRecord(messageIDs: msgIDs, readMessageIDs: readIDs))
            let status = receiptStatuses.isEmpty ? 200 : receiptStatuses.removeFirst()
            let body = status == 200 ? Data(#"{"ok":true}"#.utf8) : Data(#"{"detail":"receipt status"}"#.utf8)
            return reply(status, body)
        }
        if url.path.hasSuffix("/read"), request.httpMethod == "POST" {
            let json = (try? JSONSerialization.jsonObject(with: request.httpBody ?? Data())) as? [String: Any]
            readRequests.append(ReadRecord(
                path: url.path,
                lastReadMessageID: json?["last_read_message_id"] as? String,
                receiptMessageIDs: json?["receipt_message_ids"] as? [String]
            ))
            return reply(200, conversationReadResponse ?? Data("{}".utf8))
        }
        if url.path.hasSuffix("/unread-threads") {
            return reply(200, unreadThreadsResponse ?? Data(#"{"unread_threads":[]}"#.utf8))
        }
        if url.path.contains("/threads/") {
            return reply(200, threadResponse ?? Data("{}".utf8))
        }
        if url.path.hasSuffix("/context") {
            return reply(200, contextResponse ?? Data("{}".utf8))
        }
        if url.path.hasSuffix("/messages") {
            return reply(200, messagesResponse ?? Data(#"{"items":[],"next_before_message_id":null}"#.utf8))
        }
        return reply(200, Data(#"{"items":[]}"#.utf8))
    }
}
