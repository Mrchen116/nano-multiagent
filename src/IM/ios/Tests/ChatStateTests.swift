import XCTest
@testable import NanoIM

@MainActor
final class ChatStateTests: XCTestCase {
    private var attemptDirectory: URL!
    private var attemptStore: SendAttemptStore { SendAttemptStore(directory: attemptDirectory) }
    override func setUpWithError() throws {
        attemptDirectory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    }
    override func tearDownWithError() throws {
        if FileManager.default.fileExists(atPath: attemptDirectory.path) { try FileManager.default.removeItem(at: attemptDirectory) }
    }

    private let user = AuthUser(id: "user", username: "user", display_name: "User", owner_id: "user", locale: "en", membership_status: "active", is_company_admin: false, owned_node_ids: [], created_at: "now")

    func testDeliveryConfirmationRetriesWithoutASecondStreamEvent() async throws {
        let pair = try JSONEncoder().encode(TokenPair(access_token: "test", refresh_token: "test", user: user))
        let transport = HistoryTransport(pair: pair, latest: Data(), bridge: Data())
        let session = Session(baseURL: URL(string: "https://im.example.test")!, transport: transport,
                              credentials: ChatTestCredentials(), sendAttempts: attemptStore)
        _ = try await session.login(username: "user", password: "test")
        let store = ChatStore(client: IMClient(baseURL: session.baseURL, session: session), user: user)
        defer { store.stop() }
        let event = Data(#"{"op":"event","event_type":"message.created","event_id":1,"data":{"conversation_id":"chat","message_id":"message","sender_user_id":"peer","receipts_requested":true}}"#.utf8)
        await store.consume(try JSONDecoder().decode(UserEvent.self, from: event))
        for _ in 0..<120 {
            if await transport.receiptBatches.count == 2 { break }
            try await Task.sleep(for: .milliseconds(25))
        }
        let batches = await transport.receiptBatches
        XCTAssertEqual(batches, [["message"], ["message"]])
    }

    func testForegroundRemindersHandleHumanSentWithoutRepeatingCreation() async throws {
        let key = "nano.foregroundReminders"
        let previous = UserDefaults.standard.object(forKey: key)
        UserDefaults.standard.set(true, forKey: key)
        defer { if let previous { UserDefaults.standard.set(previous, forKey: key) } else { UserDefaults.standard.removeObject(forKey: key) } }
        let list = Data(#"{"items":[{"id":"chat","title":"Chat","participants":[],"participant_ids":["user"],"type":"group","owner_id":"user","creator_id":"user","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"now"}]}"#.utf8)
        let store = try await makeStore(list: list)
        await store.loadConversations()
        func event(_ type: String, _ id: Int, sender: String = "peer", kind: String = "user", pa: String? = nil, threadRecipients: [String]? = nil) throws -> UserEvent {
            var payload: [String: Any] = ["conversation_id": "chat", "message_id": "message", "sender_user_id": sender, "sender_type": kind]
            if let pa { payload["pa_agent_id"] = pa }
            if let threadRecipients {
                payload["thread_root_message_id"] = "root"
                payload["thread_notify_user_ids"] = threadRecipients
            }
            let data: [String: Any] = ["op": "event", "event_type": type, "event_id": id, "data": payload]
            return try JSONDecoder().decode(UserEvent.self, from: JSONSerialization.data(withJSONObject: data))
        }
        await store.consume(try event("message.sent", 1))
        XCTAssertEqual(store.banner?.conversationID, "chat")
        store.banner = nil
        await store.consume(try event("message.created", 2))
        XCTAssertNil(store.banner)
        await store.consume(try event("message.created", 3, kind: "agent"))
        XCTAssertEqual(store.banner?.conversationID, "chat")
        store.banner = nil
        await store.consume(try event("message.sent", 4, kind: "agent"))
        await store.consume(try event("message.sent", 5, sender: "user"))
        XCTAssertNil(store.banner)
        store.conversations[0].is_muted = true
        await store.consume(try event("message.sent", 6))
        XCTAssertNil(store.banner)
        store.conversations[0].is_muted = false; store.selectedID = "chat"
        await store.consume(try event("message.sent", 7))
        XCTAssertNil(store.banner)
        store.selectedID = nil
        await store.consume(try event("message.sent", 7))
        XCTAssertNil(store.banner)
        await store.consume(try event("message.created", 8, pa: "actual-pa"))
        XCTAssertEqual(store.banner?.conversationID, "chat")
        store.banner = nil
        await store.consume(try event("message.created", 9, sender: "user", pa: "own-pa"))
        XCTAssertNil(store.banner)
        await store.consume(try event("message.sent", 10, threadRecipients: ["other"]))
        XCTAssertNil(store.banner)
        await store.consume(try event("message.sent", 11, threadRecipients: ["user"]))
        XCTAssertEqual(store.banner?.conversationID, "chat")
        store.resetProjection()
    }

    func testMembershipControlWithoutCursorRemovesCachedContentAndDraft() async throws {
        // The cursor-free frame cannot tell a rename from a removal, so the detail response is
        // the only authority: it says 404 here.
        let store = try await makeStore(detail: Data("{}".utf8), detailStatus: 404)
        store.timelines["chat"] = [try message(1)]
        store.drafts["chat"] = "private draft"
        store.attachments["chat"] = [ChatAttachment(url: "/im/v1/uploads/private")]
        store.uploadDrafts["chat"] = [AttachmentUpload(data: Data("private".utf8), fileName: "private.txt", contentType: "text/plain", error: "failed")]
        store.pending["chat"] = PendingSend(content: "unsent", attachments: [])
        let event = try JSONDecoder().decode(UserEvent.self, from: Data(#"{"op":"event","event_type":"conversation.membership_changed","data":{"conversation_id":"chat"}}"#.utf8))
        await store.consume(event)
        XCTAssertNil(store.timelines["chat"])
        await store.loadConversations()
        XCTAssertNil(store.timelines["chat"])
        XCTAssertNil(store.drafts["chat"])
        XCTAssertNil(store.attachments["chat"])
        XCTAssertNil(store.uploadDrafts["chat"])
        XCTAssertNil(store.pending["chat"])
        store.resetProjection()
    }

    func testMembershipRenameKeepsDraftAndRestoresAuthorizedConversation() async throws {
        let list = Data(#"{"items":[{"id":"chat","title":"Renamed","participants":[],"participant_ids":["user"],"type":"group","owner_id":"user","creator_id":"user","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"now"}]}"#.utf8)
        let detail = Data(#"{"id":"chat","title":"Renamed","participants":[],"participant_ids":["user"],"type":"group","owner_id":"user","creator_id":"user","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"now","can_write":true}"#.utf8)
        let store = try await makeStore(list: list, detail: detail)
        store.timelines["chat"] = [try message(1)]
        store.drafts["chat"] = "keep this draft"
        store.attachments["chat"] = [ChatAttachment(url: "/im/v1/uploads/own")]
        let event = try JSONDecoder().decode(UserEvent.self, from: Data(#"{"op":"event","event_type":"conversation.membership_changed","data":{"conversation_id":"chat"}}"#.utf8))
        await store.consume(event)
        await store.loadConversations()
        XCTAssertEqual(store.drafts["chat"], "keep this draft")
        XCTAssertEqual(store.attachments["chat"]?.count, 1)
        XCTAssertEqual(store.conversations.first?.title, "Renamed")
        await store.loadChat("chat")
        XCTAssertEqual(store.timelines["chat"]?.map(\.id), ["m1"])
        store.resetProjection()
    }

    func testPublicVisitorAndDissolvedHistorySurviveSidebarRefreshUntilAccessIsRevoked() async throws {
        for dissolved in [false, true] {
            let json = """
            {"id":"chat","title":"History","participants":[],"participant_ids":[],"type":"group","owner_id":"user","creator_id":"user","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"now","visibility":"public","is_member":false,"can_write":false,"dissolved_at":\(dissolved ? "\"now\"" : "null")}
            """
            let pair = TokenPair(access_token: "test", refresh_token: "test", user: user)
            let page = try JSONEncoder().encode(MessagePage(items: [try message(1)]))
            let transport = HistoryTransport(pair: try JSONEncoder().encode(pair), latest: page, bridge: page, detail: Data(json.utf8))
            let session = Session(baseURL: URL(string: "https://im.example.test")!, transport: transport, credentials: ChatTestCredentials(), sendAttempts: attemptStore)
            _ = try await session.login(username: "user", password: "test")
            let store = ChatStore(client: IMClient(baseURL: session.baseURL, session: session), user: user)
            store.selectedID = "chat"
            await store.loadConversations(); await store.loadChat("chat")
            XCTAssertTrue(store.conversations.isEmpty)
            XCTAssertEqual(store.inspectedConversation?.can_write, false)
            XCTAssertEqual(store.timelines["chat"]?.map(\.id), ["m1"])
            await transport.revokeDetail()
            await store.loadConversations()
            XCTAssertNil(store.inspectedConversation)
            XCTAssertNil(store.timelines["chat"])
            store.resetProjection()
        }
    }

    func testOwnerObservationDecodesAsNetworkAndCannotSend() async throws {
        let data = Data(#"{"id":"chat","title":"Atlas ↔ Scout","participants":[{"type":"agent","id":"atlas"},{"type":"agent","id":"scout"}],"participant_ids":["atlas","scout"],"type":"direct","direct_kind":"agent-agent","owner_id":"other","creator_id":"atlas","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"now","is_observer":true,"is_member":false,"can_write":false}"#.utf8)
        let chat = try JSONDecoder().decode(Conversation.self, from: data)
        XCTAssertEqual(chat.is_observer, true)
        XCTAssertEqual(chat.category, "network")
        let store = try await makeStore()
        store.conversations = [chat]
        store.drafts["chat"] = "must not send"
        await store.send("chat")
        XCTAssertNil(store.pending["chat"])
        XCTAssertNil(store.timelines["chat"])
        XCTAssertEqual(store.drafts["chat"], "must not send")
        store.resetProjection()
    }

    private func makeStore(list: Data = Data(#"{"items":[]}"#.utf8), detail: Data? = nil,
                           detailStatus: Int = 200) async throws -> ChatStore {
        let pair = TokenPair(access_token: "test", refresh_token: "test", user: user)
        let page = try JSONEncoder().encode(MessagePage(items: [try message(1)]))
        let transport = HistoryTransport(pair: try JSONEncoder().encode(pair), latest: page, bridge: page,
                                         list: list, detail: detail, detailStatus: detailStatus)
        let session = Session(baseURL: URL(string: "https://im.example.test")!, transport: transport, credentials: ChatTestCredentials(), sendAttempts: attemptStore)
        _ = try await session.login(username: "user", password: "test")
        return ChatStore(client: IMClient(baseURL: session.baseURL, session: session), user: user)
    }

    func testMessageLocatorChecksAccessAndBridgesHistory() async throws {
        let detail = Data(#"{"id":"chat","title":"Chat","participants":[],"participant_ids":["user"],"type":"group","owner_id":"user","creator_id":"user","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"now"}"#.utf8)
        let latest = try JSONEncoder().encode(MessagePage(items: [message(3)], next_before_message_id: "m3"))
        let older = try JSONEncoder().encode(MessagePage(items: [message(1), message(2)]))
        let pair = try JSONEncoder().encode(TokenPair(access_token: "test", refresh_token: "test", user: user))
        let transport = HistoryTransport(pair: pair, latest: latest, bridge: older, detail: detail)
        let session = Session(baseURL: URL(string: "https://im.example.test")!, transport: transport,
                              credentials: ChatTestCredentials(), sendAttempts: attemptStore)
        _ = try await session.login(username: "user", password: "test")
        let store = ChatStore(client: IMClient(baseURL: session.baseURL, session: session), user: user)
        let target = ChatMessageLocation(conversationID: "chat", messageID: "m1")
        store.messageLocation = target
        try await store.locate(target)
        let cursors = await transport.cursors
        XCTAssertEqual(cursors, [nil, "m3"])
        XCTAssertEqual(store.timelines["chat"]?.map(\.id), ["m1", "m2", "m3"])

        store.timelines["chat"] = nil
        let pageStarted = expectation(description: "older page in flight")
        await transport.holdOlderPage { pageStarted.fulfill() }
        let locating = Task { try await store.locate(target) }
        await fulfillment(of: [pageStarted], timeout: 5)
        store.messageLocation = nil
        await transport.releaseOlderPage()
        do { try await locating.value; XCTFail("A retired location must not scroll") }
        catch is CancellationError { }
        await transport.revokeDetail()
        store.messageLocation = target
        do { try await store.locate(target); XCTFail("A cached quote must not bypass revoked access") }
        catch let error as APIError { XCTAssertEqual(error.status, 403) }
        XCTAssertNil(store.timelines["chat"])
        store.resetProjection()
    }

    func testReconnectFillsMoreThanOnePageGapBeforeKeepingOlderCursor() async throws {
        let latest = try (62...121).map { try message($0) }
        let bridge = try (2...61).map { try message($0) }
        let pair = TokenPair(access_token: "test-access", refresh_token: "test-refresh", user: user)
        let transport = HistoryTransport(pair: try JSONEncoder().encode(pair), latest: try JSONEncoder().encode(MessagePage(items: latest, next_before_message_id: "m62")), bridge: try JSONEncoder().encode(MessagePage(items: bridge, next_before_message_id: "m2")))
        let session = Session(baseURL: URL(string: "https://im.example.test")!, transport: transport, credentials: ChatTestCredentials(), sendAttempts: attemptStore)
        _ = try await session.login(username: "user", password: "test")
        let store = ChatStore(client: IMClient(baseURL: session.baseURL, session: session), user: user)
        store.timelines["chat"] = try (1...60).map { try message($0) }
        store.before["chat"] = "m1"
        await store.loadChat("chat")
        XCTAssertEqual(store.timelines["chat"]?.map(\.id), (1...121).map { "m\($0)" })
        XCTAssertEqual(store.before["chat"], "m1")
        let cursors = await transport.cursors
        XCTAssertEqual(cursors, [nil, "m62"])
        store.resetProjection()
    }

    func testLiveProcessEventsRefreshTheSelectedChatFromTheIMSnapshot() async throws {
        let pair = try JSONEncoder().encode(TokenPair(access_token: "test", refresh_token: "test", user: user))
        let list = Data(#"{"items":[{"id":"chat","title":"Chat","participants":[],"participant_ids":["user"],"type":"direct","owner_id":"user","creator_id":"user","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"now"}]}"#.utf8)
        let latest = Data(#"{"items":[{"type":"message","message":{"id":"m1","conversation_id":"chat","sender":{"type":"agent","id":"agent"},"sender_user_id":"agent-user","sender_type":"agent","content":"","attachments":[],"delivery_status":"running","created_at":"now","permission_requests":[],"thinking":[{"seq":7,"text":"Observed thought"}],"reply_process":[{"item_id":"draft-wire","kind":"draft","run_id":"run","text":"Unpublished draft"},{"item_id":"handoff","kind":"segment_handoff","run_id":"next","successor_message_id":"m2"},{"item_id":"revalidation","kind":"revalidation","run_id":"next","source_messages":[],"predecessor_message_id":"m1","status":"running"}]}}],"next_before_message_id":null}"#.utf8)
        let transport = HistoryTransport(pair: pair, latest: latest, bridge: latest, list: list)
        let session = Session(baseURL: URL(string: "https://im.example.test")!, transport: transport, credentials: ChatTestCredentials(), sendAttempts: attemptStore)
        _ = try await session.login(username: "user", password: "test")
        let store = ChatStore(client: IMClient(baseURL: session.baseURL, session: session), user: user)
        defer { store.stop() }
        store.selectedID = "chat"
        let thought = Data(#"{"op":"event","event_id":10,"event_type":"thinking.segment","data":{"conversation_id":"chat","message_id":"m1","segment":{"seq":7,"text":"Observed thought"}}}"#.utf8)
        let draft = Data(#"{"op":"event","event_id":11,"event_type":"reply_process.upserted","data":{"conversation_id":"chat","message_id":"m1","item":{"item_id":"draft-wire","kind":"draft","run_id":"run","text":"Unpublished draft"}}}"#.utf8)
        for frame in [thought, draft] { await store.consume(try JSONDecoder().decode(UserEvent.self, from: frame)) }
        for _ in 0..<120 {
            if store.timelines["chat"]?.first?.message?.reply_process?.count == 3 { break }
            try await Task.sleep(for: .milliseconds(25))
        }
        let message = try XCTUnwrap(store.timelines["chat"]?.first?.message)
        XCTAssertEqual(message.thinking?.first?.text, "Observed thought")
        XCTAssertEqual(message.reply_process?.compactMap { $0["kind"].stringValue }, ["draft", "segment_handoff", "revalidation"])
    }

    func testExecutionCleanupOnReconnectDiscardsOldPagesAndRestoresReadingPosition() async throws {
        let pair = TokenPair(access_token: "test-access", refresh_token: "test-refresh", user: user)
        let list = Data(#"{"items":[{"id":"chat","title":"Chat","participants":[],"participant_ids":["user"],"type":"group","owner_id":"user","creator_id":"user","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"now","execution_cleanup_revision":2}]}"#.utf8)
        let latest = try JSONEncoder().encode(MessagePage(items: [message(2)], next_before_message_id: "m2", execution_cleanup_revision: 2))
        let older = try JSONEncoder().encode(MessagePage(items: [message(1)], execution_cleanup_revision: 2))
        let transport = HistoryTransport(pair: try JSONEncoder().encode(pair), latest: latest, bridge: older, list: list)
        let session = Session(baseURL: URL(string: "https://im.example.test")!, transport: transport, credentials: ChatTestCredentials(), sendAttempts: attemptStore)
        _ = try await session.login(username: "user", password: "test")
        let store = ChatStore(client: IMClient(baseURL: session.baseURL, session: session), user: user)
        var prior = try message(1)
        prior.message?.thinking = [ChatThinking(seq: 1, text: "old execution details")]
        store.timelines["chat"] = [prior]
        store.before["chat"] = "old"
        store.recordReadingPosition("m1", in: "chat")

        await store.loadConversations()
        XCTAssertNil(store.timelines["chat"])
        XCTAssertNil(store.before["chat"])
        await store.loadChat("chat")

        XCTAssertEqual(store.timelines["chat"]?.map(\.id), ["m1", "m2"])
        XCTAssertNil(store.timelines["chat"]?.first?.message?.thinking)
        XCTAssertEqual(store.timelines["chat"]?.first?.message?.content, prior.message?.content)
        XCTAssertEqual(store.restoreReadingPositions["chat"], "m1")
        store.resetProjection()
    }

    func testLostSendResponseRequiresExplicitRetryWithSameKeyAndNoDuplicateHistory() async throws {
        let pair = TokenPair(access_token: "test", refresh_token: "test", user: user)
        let received = try message(1)
        let list = Data(#"{"items":[{"id":"chat","title":"Chat","participants":[],"participant_ids":["user"],"type":"group","owner_id":"user","creator_id":"user","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"now"}]}"#.utf8)
        let transport = LostSendTransport(pair: try JSONEncoder().encode(pair), message: try JSONEncoder().encode(received.message!), page: try JSONEncoder().encode(MessagePage(items: [received])), list: list)
        let session = Session(baseURL: URL(string: "https://im.example.test")!, transport: transport, credentials: ChatTestCredentials(), sendAttempts: attemptStore)
        _ = try await session.login(username: "user", password: "test")
        let store = ChatStore(client: IMClient(baseURL: session.baseURL, session: session), user: user)
        store.drafts["chat"] = "message 1"
        await store.send("chat")
        XCTAssertNotNil(store.pending["chat"])
        XCTAssertNotNil(store.errors["chat"])
        XCTAssertEqual(store.timelines["chat"]?.map(\.id), ["m1"])

        // History recovery and the normal send action must not silently resend.
        await store.loadChat("chat")
        await store.send("chat")
        let initialKeys = await transport.keys
        let timezones = await transport.timezones
        XCTAssertEqual(timezones, [TimeZone.autoupdatingCurrent.identifier])
        XCTAssertEqual(initialKeys.count, 1)
        XCTAssertFalse(initialKeys[0].isEmpty)
        store.drafts["chat"] = "a newer draft"
        await store.send("chat", retry: true)
        let retryKeys = await transport.keys
        XCTAssertEqual(retryKeys, [initialKeys[0], initialKeys[0]])
        XCTAssertNil(store.pending["chat"])
        XCTAssertEqual(store.drafts["chat"], "a newer draft")
        XCTAssertEqual(store.timelines["chat"]?.map(\.id), ["m1"])
        store.resetProjection()
    }

    func testFailedUploadBlocksNormalSendAndTextOnlyKeepsEveryAttachment() async throws {
        let (store, transport) = try await makeUploadStore(statuses: [503, 200])
        store.drafts["chat"] = "text stays available"
        store.attachments["chat"] = [ChatAttachment(url: "/im/v1/uploads/already-uploaded")]
        await store.addUpload("chat", data: Data("retry me".utf8), name: "failed.txt", type: "text/plain")
        let uploadID = try XCTUnwrap(store.uploadDrafts["chat"]?.first?.id)
        XCTAssertNotNil(store.uploadDrafts["chat"]?.first?.error)
        await store.send("chat")
        let blocked = await transport.sentFiles
        XCTAssertTrue(blocked.isEmpty)
        XCTAssertEqual(store.drafts["chat"], "text stays available")
        await store.send("chat", textOnly: true)
        let textOnly = await transport.sentFiles
        XCTAssertEqual(textOnly, [[]])
        XCTAssertEqual(store.drafts["chat"], "")
        XCTAssertEqual(store.attachments["chat"]?.map(\.id), ["/im/v1/uploads/already-uploaded"])
        XCTAssertEqual(store.uploadDrafts["chat"]?.first?.id, uploadID)
        await store.retryUpload("chat", uploadID: uploadID)
        XCTAssertTrue(store.uploadDrafts["chat"]?.isEmpty == true)
        XCTAssertEqual(store.attachments["chat"]?.count, 2)
        let bytes = await transport.uploadBodies
        XCTAssertEqual(bytes, [Data("retry me".utf8), Data("retry me".utf8)])
        store.resetProjection()
    }

    func testUploadRetryWaitsForRetryAfterThenKeepsFileUntilSuccess() async throws {
        let (store, transport) = try await makeUploadStore(statuses: [429, 200])
        await store.addUpload("chat", data: Data("cooldown".utf8), name: "cooldown.txt", type: "text/plain")
        let uploadID = try XCTUnwrap(store.uploadDrafts["chat"]?.first?.id)
        let retryAt = try XCTUnwrap(store.uploadDrafts["chat"]?.first?.retryAt)
        XCTAssertGreaterThan(retryAt.timeIntervalSinceNow, 15)
        await store.retryUpload("chat", uploadID: uploadID)
        let waiting = await transport.uploadBodies
        XCTAssertEqual(waiting.count, 1)
        store.uploadDrafts["chat"]?[0].retryAt = .distantPast
        await store.retryUpload("chat", uploadID: uploadID)
        let retried = await transport.uploadBodies
        XCTAssertEqual(retried.count, 2)
        XCTAssertTrue(store.uploadDrafts["chat"]?.isEmpty == true)
        XCTAssertEqual(store.attachments["chat"]?.count, 1)
        store.resetProjection()
    }

    func testUploadFinishedAfterStoreClearCannotRestorePrivateDraft() async throws {
        let (store, transport) = try await makeUploadStore(statuses: [200], gated: true)
        let task = Task { await store.addUpload("chat", data: Data("private".utf8), name: "private.txt", type: "text/plain") }
        await transport.waitForUpload()
        store.resetProjection()
        await transport.releaseUpload()
        await task.value
        XCTAssertTrue(store.attachments.isEmpty)
        XCTAssertTrue(store.uploadDrafts.isEmpty)
        XCTAssertTrue(store.conversations.isEmpty)
    }

    func testUploadCompletesWhenRealtimeStopsForBackground() async throws {
        for status in [200, 503] {
            let (store, transport) = try await makeUploadStore(statuses: [status], gated: true)
            let task = Task { await store.addUpload("chat", data: Data("background".utf8), name: "background.txt", type: "text/plain") }
            await transport.waitForUpload()
            store.stop()
            await transport.releaseUpload()
            await task.value
            if status == 200 {
                XCTAssertTrue(store.uploadDrafts["chat"]?.isEmpty == true)
                XCTAssertEqual(store.attachments["chat"]?.count, 1)
            } else {
                XCTAssertEqual(store.uploadDrafts["chat"]?.first?.uploading, false)
                XCTAssertNotNil(store.uploadDrafts["chat"]?.first?.error)
            }
            store.resetProjection()
        }
    }

    private func makeUploadStore(statuses: [Int], gated: Bool = false) async throws -> (ChatStore, UploadTransport) {
        let pair = TokenPair(access_token: "test", refresh_token: "test", user: user)
        let list = Data(#"{"items":[{"id":"chat","title":"Chat","participants":[],"participant_ids":["user"],"type":"group","owner_id":"user","creator_id":"user","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"now"}]}"#.utf8)
        let transport = UploadTransport(pair: try JSONEncoder().encode(pair), message: try JSONEncoder().encode(message(1).message!), list: list, statuses: statuses, gated: gated)
        let session = Session(baseURL: URL(string: "https://im.example.test")!, transport: transport, credentials: ChatTestCredentials(), sendAttempts: attemptStore)
        _ = try await session.login(username: "user", password: "test")
        let store = ChatStore(client: IMClient(baseURL: session.baseURL, session: session), user: user)
        await store.loadConversations()
        return (store, transport)
    }

    private func message(_ n: Int) throws -> TimelineItem {
        let createdAt = ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: TimeInterval(n)))
        let payload: [String: Any] = ["type":"message", "message":["id":"m\(n)","conversation_id":"chat","sender":["type":"agent","id":"agent"],"sender_user_id":"agent-user","sender_type":"agent","content":"message \(n)","attachments":[],"delivery_status":"completed","created_at":createdAt]]
        return try JSONDecoder().decode(TimelineItem.self, from: JSONSerialization.data(withJSONObject: payload))
    }
}

private actor UploadTransport: HTTPTransport {
    let pair: Data; let message: Data; let list: Data
    var statuses: [Int]
    let gated: Bool
    var uploadBodies: [Data] = []
    var sentFiles: [[String]] = []
    private var started = false
    private var startWaiter: CheckedContinuation<Void, Never>?
    private var release: CheckedContinuation<Void, Never>?
    init(pair: Data, message: Data, list: Data, statuses: [Int], gated: Bool) {
        self.pair = pair; self.message = message; self.list = list; self.statuses = statuses; self.gated = gated
    }
    func waitForUpload() async {
        if !started { await withCheckedContinuation { startWaiter = $0 } }
    }
    func releaseUpload() { release?.resume(); release = nil }
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let url = request.url!
        var status = 200
        let body: Data
        if url.path.contains("/auth/") { body = pair }
        else if url.path == "/im/v1/uploads" {
            uploadBodies.append(request.httpBody ?? Data())
            if gated { await withCheckedContinuation { release = $0; started = true; startWaiter?.resume(); startWaiter = nil } }
            status = statuses.removeFirst()
            body = status == 200 ? Data(#"{"url":"/im/v1/uploads/new","file_name":"uploaded.txt","content_type":"text/plain"}"#.utf8) : Data(#"{"detail":"fixture failure"}"#.utf8)
        } else if request.httpMethod == "POST", url.path.hasSuffix("/messages") {
            let payload = try JSONSerialization.jsonObject(with: request.httpBody!) as! [String: Any]
            sentFiles.append((payload["attachments"] as! [[String: Any]]).map { $0["url"] as! String })
            body = message
        } else { body = list }
        return (body, HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: status == 429 ? ["Retry-After":"20"] : [:])!)
    }
}

private actor LostSendTransport: HTTPTransport {
    let pair: Data; let message: Data; let page: Data; let list: Data
    var keys: [String] = []
    var timezones: [String] = []
    init(pair: Data, message: Data, page: Data, list: Data) { self.pair = pair; self.message = message; self.page = page; self.list = list }
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let url = request.url!
        let body: Data
        if url.path.contains("/auth/") { body = pair }
        else if request.httpMethod == "POST", url.path.hasSuffix("/messages") {
            keys.append(request.value(forHTTPHeaderField: "Idempotency-Key") ?? "")
            let payload = try JSONSerialization.jsonObject(with: request.httpBody!) as! [String: Any]
            timezones.append(payload["timezone"] as? String ?? "")
            if keys.count == 1 { throw URLError(.networkConnectionLost) }
            body = message
        } else if url.path == "/im/v1/conversations" { body = list }
        else if url.path.contains("/message-attempts/") {
            return (Data(#"{"detail":"not found"}"#.utf8), HTTPURLResponse(url: url, statusCode: 404, httpVersion: nil, headerFields: [:])!)
        }
        else { body = page }
        return (body, HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: [:])!)
    }
}
private struct ChatTestCredentials: CredentialStore {
    func load() throws -> StoredSession? { nil }
    func save(_ value: StoredSession) throws {}
    func remove() throws {}
}
private actor HistoryTransport: HTTPTransport {
    let pair: Data; let latest: Data; let bridge: Data; let list: Data
    var cursors: [String?] = []
    var receiptBatches: [[String]] = []
    var detail: Data?
    var detailStatus = 200
    private var onOlderPage: (@Sendable () -> Void)?
    private var heldPage: CheckedContinuation<Void, Never>?
    func holdOlderPage(_ started: @escaping @Sendable () -> Void) { onOlderPage = started }
    func releaseOlderPage() { heldPage?.resume(); heldPage = nil }
    func revokeDetail() { detailStatus = 404 }
    init(pair: Data, latest: Data, bridge: Data, list: Data = Data(#"{"items":[]}"#.utf8), detail: Data? = nil,
         detailStatus: Int = 200) {
        self.pair = pair; self.latest = latest; self.bridge = bridge; self.list = list
        self.detail = detail; self.detailStatus = detailStatus
    }
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let url = request.url!
        let body: Data
        if url.path.contains("/auth/") { body = pair }
        else if url.path == "/im/v1/conversations" { body = list }
        else if url.path == "/im/v1/message-receipts" {
            let payload = try JSONDecoder().decode([String: [String]].self, from: request.httpBody ?? Data())
            receiptBatches.append(payload["message_ids"] ?? [])
            let status = receiptBatches.count == 1 ? 503 : 200
            return (Data(#"{"ok":true}"#.utf8), HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: [:])!)
        }
        else if url.path == "/im/v1/conversations/chat", let detail {
            return (detailStatus == 200 ? detail : Data(#"{"detail":"not found"}"#.utf8), HTTPURLResponse(url: url, statusCode: detailStatus, httpVersion: nil, headerFields: [:])!)
        }
        else {
            let cursor = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "before_message_id" }?.value
            if cursor != nil, let started = onOlderPage {
                onOlderPage = nil
                await withCheckedContinuation { heldPage = $0; started() }
            }
            cursors.append(cursor); body = cursor == nil ? latest : bridge
        }
        return (body, HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: [:])!)
    }
}
