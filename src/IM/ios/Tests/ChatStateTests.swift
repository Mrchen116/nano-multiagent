import UIKit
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

    func testGroupVisibilitySeparatesMemberDefaultsFromUserChoices() {
        var creator = user
        creator.owner_id = "account"
        let assistant = Contact(user_id: "bot", kind: "agent", display_name: "Planner", agent_id: "planner",
                                owner_id: creator.owner_id, collaboration_scope: "team")
        let teammate = Contact(user_id: "other", kind: "human", display_name: "Lin")
        func visibility(_ contacts: [Contact], _ choice: String? = nil) -> NewGroupVisibility {
            NewGroupVisibility(contacts: contacts, user: creator, choice: choice)
        }

        XCTAssertEqual(visibility([assistant]).displayed, "private")
        XCTAssertNil(visibility([assistant]).requested)
        XCTAssertEqual(visibility([assistant, teammate]).displayed, "public")
        XCTAssertNil(visibility([assistant, teammate]).requested)
        XCTAssertEqual(visibility([assistant], "public").requested, "public")
        XCTAssertEqual(visibility([assistant, teammate], "private").requested, "private")
        var other = assistant
        other.owner_id = "other"
        XCTAssertEqual(visibility([other]).displayed, "public")
        for scope in ["owner_only", "project"] {
            var restricted = assistant
            restricted.collaboration_scope = scope
            let locked = visibility([restricted], "public")
            XCTAssertTrue(locked.isLocked)
            XCTAssertEqual(locked.displayed, "private")
            XCTAssertEqual(locked.requested, "private")
        }
    }

    private func authenticatedStore(_ transport: any HTTPTransport) async throws -> ChatStore {
        let session = Session(baseURL: URL(string: "https://im.example.test")!, transport: transport,
                              credentials: DiscardingCredentials(), sendAttempts: attemptStore)
        _ = try await session.login(username: "user", password: "test")
        return ChatStore(client: IMClient(baseURL: session.baseURL, session: session), user: user)
    }

    func testDeliveryConfirmationRetriesWithoutASecondStreamEvent() async throws {
        let pair = try TokenPair(access_token: "test", refresh_token: "test", user: user).responseFixture()
        let transport = HistoryTransport(pair: pair, latest: Data(), bridge: Data())
        let store = try await authenticatedStore(transport)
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
        let list = Data(#"{"items":[{"id":"chat","title":"Chat","participants":[],"direct_kind":null,"last_message_preview":null,"last_message_at":null,"participant_ids":["user"],"type":"group","owner_id":"user","creator_id":"user","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"now"}]}"#.utf8)
        let store = try await makeStore(list: list)
        await store.conversationUpdates.loadConversations()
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
        store.inbox.editFirstConversation { $0.is_muted = true }
        await store.consume(try event("message.sent", 6))
        XCTAssertNil(store.banner)
        store.inbox.editFirstConversation { $0.is_muted = false }; store.selectedID = "chat"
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
        store.history.replaceWindow([try message(1)], in: "chat")
        store.composer.drafts["chat"] = "private draft"
        store.uploads.attachments["chat"] = [ChatAttachment(url: "/im/v1/uploads/private")]
        store.uploads.uploadDrafts["chat"] = [AttachmentUpload(data: Data("private".utf8), fileName: "private.txt", contentType: "text/plain", error: "failed")]
        store.outbox.pending["chat"] = PendingSend(content: "unsent", attachments: [])
        let event = try JSONDecoder().decode(UserEvent.self, from: Data(#"{"op":"event","event_type":"conversation.membership_changed","data":{"conversation_id":"chat"}}"#.utf8))
        await store.consume(event)
        XCTAssertNil(store.history.timelines["chat"])
        await store.conversationUpdates.loadConversations()
        XCTAssertNil(store.history.timelines["chat"])
        XCTAssertNil(store.composer.drafts["chat"])
        XCTAssertNil(store.uploads.attachments["chat"])
        XCTAssertNil(store.uploads.uploadDrafts["chat"])
        XCTAssertNil(store.outbox.pending["chat"])
        store.resetProjection()
    }

    func testMembershipRenameKeepsDraftAndRestoresAuthorizedConversation() async throws {
        let list = Data(#"{"items":[{"id":"chat","title":"Renamed","participants":[],"direct_kind":null,"last_message_preview":null,"last_message_at":null,"participant_ids":["user"],"type":"group","owner_id":"user","creator_id":"user","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"now"}]}"#.utf8)
        let detail = Data(#"{"id":"chat","title":"Renamed","participants":[],"direct_kind":null,"last_message_preview":null,"last_message_at":null,"participant_ids":["user"],"type":"group","owner_id":"user","creator_id":"user","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"now","can_write":true}"#.utf8)
        let store = try await makeStore(list: list, detail: detail)
        store.history.replaceWindow([try message(1)], in: "chat")
        store.composer.drafts["chat"] = "keep this draft"
        store.uploads.attachments["chat"] = [ChatAttachment(url: "/im/v1/uploads/own")]
        let event = try JSONDecoder().decode(UserEvent.self, from: Data(#"{"op":"event","event_type":"conversation.membership_changed","data":{"conversation_id":"chat"}}"#.utf8))
        await store.consume(event)
        await store.conversationUpdates.loadConversations()
        XCTAssertEqual(store.composer.drafts["chat"], "keep this draft")
        XCTAssertEqual(store.uploads.attachments["chat"]?.count, 1)
        XCTAssertEqual(store.inbox.conversations.first?.title, "Renamed")
        await store.loadChat("chat")
        XCTAssertEqual(store.history.timelines["chat"]?.map(\.id), ["m1"])
        store.resetProjection()
    }

    func testPublicVisitorAndDissolvedHistorySurviveSidebarRefreshUntilAccessIsRevoked() async throws {
        for dissolved in [false, true] {
            let json = """
            {"id":"chat","title":"History","participants":[],"direct_kind":null,"last_message_preview":null,"last_message_at":null,"participant_ids":[],"type":"group","owner_id":"user","creator_id":"user","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"now","visibility":"public","is_member":false,"can_write":false,"dissolved_at":\(dissolved ? "\"now\"" : "null")}
            """
            let pair = TokenPair(access_token: "test", refresh_token: "test", user: user)
            let page = try wireFixture(MessagePage(items: [try message(1)]))
            let transport = HistoryTransport(pair: try pair.responseFixture(), latest: page, bridge: page, detail: Data(json.utf8))
            let store = try await authenticatedStore(transport)
            store.selectedID = "chat"
            await store.conversationUpdates.loadConversations(); await store.loadChat("chat")
            XCTAssertTrue(store.inbox.conversations.isEmpty)
            XCTAssertEqual(store.inbox.inspectedConversation?.can_write, false)
            XCTAssertEqual(store.history.timelines["chat"]?.map(\.id), ["m1"])
            await transport.revokeDetail()
            await store.conversationUpdates.loadConversations()
            XCTAssertNil(store.inbox.inspectedConversation)
            XCTAssertNil(store.history.timelines["chat"])
            store.resetProjection()
        }
    }

    func testOwnerObservationDecodesAsNetworkAndCannotSend() async throws {
        let data = Data(#"{"id":"chat","title":"Atlas ↔ Scout","participants":[{"type":"agent","id":"atlas"},{"type":"agent","id":"scout"}],"last_message_preview":null,"last_message_at":null,"participant_ids":["atlas","scout"],"type":"direct","direct_kind":"agent-agent","owner_id":"other","creator_id":"atlas","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"now","is_observer":true,"is_member":false,"can_write":false}"#.utf8)
        let chat = try JSONDecoder().decode(Conversation.self, from: data)
        XCTAssertEqual(chat.is_observer, true)
        XCTAssertEqual(chat.category, "network")
        let store = try await makeStore()
        store.inbox.projectList([chat])
        store.composer.drafts["chat"] = "must not send"
        await store.send("chat")
        XCTAssertNil(store.outbox.pending["chat"])
        XCTAssertNil(store.history.timelines["chat"])
        XCTAssertEqual(store.composer.drafts["chat"], "must not send")
        store.resetProjection()
    }

    private func makeStore(list: Data = Data(#"{"items":[]}"#.utf8), detail: Data? = nil,
                           detailStatus: Int = 200) async throws -> ChatStore {
        let pair = TokenPair(access_token: "test", refresh_token: "test", user: user)
        let page = try wireFixture(MessagePage(items: [try message(1)]))
        let transport = HistoryTransport(pair: try pair.responseFixture(), latest: page, bridge: page,
                                         list: list, detail: detail, detailStatus: detailStatus)
        let session = Session(baseURL: URL(string: "https://im.example.test")!, transport: transport, credentials: DiscardingCredentials(), sendAttempts: attemptStore)
        _ = try await session.login(username: "user", password: "test")
        return ChatStore(client: IMClient(baseURL: session.baseURL, session: session), user: user)
    }

    func testLocatorReadsOneContextWindowAndKeepsLiveHistoryAndAccessSeparate() async throws {
        let (store, transport) = try await locatorFixture()
        let target = ChatMessageLocation(conversationID: "chat", messageID: "m220")
        store.history.replaceWindow([try message(1000)], in: "chat")
        store.history.before["chat"] = "m1000"
        store.messageLocation = target
        guard case .history(var page) = try await store.locate(target) else { return XCTFail("Expected an anchored history window") }
        XCTAssertEqual(page.items.map(\.id), ["m219", "m220", "m221"])
        XCTAssertEqual(store.history.timelines["chat"]?.map(\.id), ["m1000"])
        XCTAssertEqual(store.history.before["chat"], "m1000")
        let reads = await transport.locationReads
        XCTAssertEqual(reads, ["m220/context?direction=around"])
        let older = try await store.readMessageContext("chat", cursor: XCTUnwrap(page.previous_cursor), direction: .before)
        page.extend(with: older, direction: .before)
        XCTAssertEqual(page.items.map(\.id), ["m218", "m219", "m220", "m221"])
        XCTAssertEqual(page.next_cursor, "m221")
        let newer = try await store.readMessageContext("chat", cursor: XCTUnwrap(page.next_cursor), direction: .after)
        page.extend(with: newer, direction: .after)
        XCTAssertEqual(page.items.last?.id, "m222")
        XCTAssertNil(page.previous_cursor)
        XCTAssertNil(page.next_cursor)
        let live = ChatMessageLocation(conversationID: "chat", messageID: "m1000")
        store.messageLocation = live
        guard case .live = try await store.locate(live) else { return XCTFail("An already loaded message stays in the live timeline") }
        let historyCursors = await transport.cursors
        XCTAssertTrue(historyCursors.isEmpty)
        await transport.revokeDetail()
        do { _ = try await store.locate(live); XCTFail("Cached content cannot bypass revoked access") }
        catch let error as APIError { XCTAssertEqual(error.status, 403) }
        XCTAssertNil(store.visibleContext(page, in: "chat"))
        XCTAssertNil(store.history.timelines["chat"])
        store.resetProjection()
    }

    func testLocatorRetiresLateContextWhenTargetChanges() async throws {
        let (store, transport) = try await locatorFixture()
        let target = ChatMessageLocation(conversationID: "chat", messageID: "m220")
        store.messageLocation = target
        let started = expectation(description: "context request in flight")
        await transport.holdContext { started.fulfill() }
        let loading = Task { try await store.locate(target) }
        await fulfillment(of: [started], timeout: 5)
        store.messageLocation = nil
        await transport.releaseContext()
        do { _ = try await loading.value; XCTFail("A retired location must not scroll") }
        catch is CancellationError {}
        store.resetProjection()
    }

    func testLocatorOpensSearchAndWorkLinksInTheReplyThread() async throws {
        let (store, transport) = try await locatorFixture()
        let origin = URL(string: "https://im.example.test")!
        for path in ["/chat/chat?thread=m1&message_id=m42", "/chat/chat?message_id=m42"] {
            let target = try XCTUnwrap(ChatMessageLocation.from(URL(string: path, relativeTo: origin)!.absoluteURL, origin: origin))
            store.messageLocation = target
            guard case .thread(let root) = try await store.locate(target) else { return XCTFail("A reply must open its thread") }
            XCTAssertEqual(root.id, "m1")
            XCTAssertEqual(target.messageID, "m42")
        }
        let reads = await transport.locationReads
        XCTAssertEqual(reads, ["m1", "m42", "m1"])
        let pages = await transport.cursors
        XCTAssertTrue(pages.isEmpty)
        store.resetProjection()
    }

    func testLocatorWorkActionsPreserveSenderAndDelegationPermissions() throws {
        let work = ChatWorkNavigation()
        let contact = Contact(user_id: "agent-user", kind: "agent", display_name: "Helper", agent_id: "agent", owner_id: user.id)
        var reply = try XCTUnwrap(try message(42).message)
        reply.thread_root_message_id = "m1"
        work.activityAction(for: reply, contact: contact)?()
        XCTAssertEqual(work.activity, contact)
        work.workAction(for: reply, contact: contact, user: user)?()
        XCTAssertEqual(work.destination?.messageID, reply.id)
        XCTAssertEqual(work.destination?.canManage, true)
        reply.delegation = .object(["authorized_by": .string("someone-else")])
        XCTAssertNil(work.workAction(for: reply, contact: contact, user: user))
        reply.work_record_deleted = true
        XCTAssertNil(work.activityAction(for: reply, contact: contact))
    }

    private func locatorFixture() async throws -> (ChatStore, HistoryTransport) {
        let detail = Data(#"{"id":"chat","title":"Chat","participants":[],"direct_kind":null,"last_message_preview":null,"last_message_at":null,"participant_ids":["user"],"type":"group","owner_id":"user","creator_id":"user","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"now"}"#.utf8)
        let pair = try TokenPair(access_token: "test", refresh_token: "test", user: user).responseFixture()
        let transport = HistoryTransport(pair: pair, latest: Data(), bridge: Data(), detail: detail)
        func context(_ numbers: [Int], previous: String? = nil, next: String? = nil) throws -> Data {
            let items = try numbers.map { try JSONSerialization.jsonObject(with: wireFixture(try message($0))) }
            return try JSONSerialization.data(withJSONObject: ["items": items, "execution_cleanup_revision": 0,
                                                               "previous_cursor": previous as Any? ?? NSNull(), "next_cursor": next as Any? ?? NSNull()])
        }
        var reply = try XCTUnwrap(try message(42).message)
        reply.thread_root_message_id = "m1"
        func envelope(_ item: ChatMessage) throws -> Data {
            try JSONSerialization.data(withJSONObject: ["message": JSONSerialization.jsonObject(with: wireFixture(item)), "execution_cleanup_revision": 0])
        }
        await transport.setLocationResponses(try [
            "m220/context?direction=around": context([219, 220, 221], previous: "m219", next: "m221"),
            "m219/context?direction=before": context([218], next: "m218"),
            "m221/context?direction=after": context([222], previous: "m222"),
            "m42": envelope(reply),
            "m1": envelope(XCTUnwrap(message(1).message))
        ])
        return (try await authenticatedStore(transport), transport)
    }

    private func topicEvent(_ eventID: Int, root: String = "m1", read: Bool = false) throws -> UserEvent {
        let data: [String: Any] = ["conversation_id":"chat", "thread_root_message_id":root, "thread_unread_count":0]
        let event: [String: Any] = ["op":"event", "event_type": read ? "conversation.read" : "message.created",
                                    "event_id":eventID, "data":data]
        return try JSONDecoder().decode(UserEvent.self, from: JSONSerialization.data(withJSONObject: event))
    }

    func testThreadBurstRefreshesFirstAndTrailingReply() async throws {
        let (store, transport) = try await locatorFixture()
        defer { store.stop() }
        store.selectedID = "chat"
        store.openThreadRoot = "m1"
        store.history.replaceWindow([try message(1)], in: "chat")
        let held = expectation(description: "first unread request")
        await transport.holdUnread { held.fulfill() }
        await store.consume(try topicEvent(1))
        await fulfillment(of: [held], timeout: 5)
        for id in 2...20 { await store.consume(try topicEvent(id)) }
        XCTAssertEqual(store.threadRevision, 20)
        await transport.releaseUnread()
        for _ in 0..<100 {
            if store.receipts.unreadThreads["chat"]?.first?.unread_count == 2, await transport.locationReads.count >= 2 { break }
            try await Task.sleep(for: .milliseconds(2))
        }
        let reads = await transport.locationReads
        let unread = await transport.unreadReads
        XCTAssertEqual(unread, 2)
        XCTAssertEqual(reads, ["m1", "m1"])
        XCTAssertEqual(store.receipts.unreadThreads["chat"]?.first?.unread_count, 2)
    }

    func testThreadReadDuringRefreshKeepsOtherRootsAndLatestPreview() async throws {
        let (store, transport) = try await locatorFixture()
        defer { store.stop() }
        store.selectedID = "chat"
        var root = try message(1)
        root.message?.thread = ThreadSummary(reply_count: 1, unread_count: 1, latest_preview: nil, latest_at: nil, participants: [])
        store.history.replaceWindow([root, try message(2)], in: "chat")
        root.message?.thread?.reply_count = 2
        let detail = try JSONSerialization.jsonObject(with: wireFixture(XCTUnwrap(root.message)))
        await transport.setLocationResponses(["m1":try JSONSerialization.data(withJSONObject:["message":detail,"execution_cleanup_revision":0])])
        let held = expectation(description: "unread list in flight")
        let rootHeld = expectation(description: "root detail in flight")
        await transport.holdUnread { held.fulfill() }
        await transport.holdContext { rootHeld.fulfill() }
        await store.consume(try topicEvent(1))
        await fulfillment(of: [held, rootHeld], timeout: 5)
        await store.consume(try topicEvent(2, read: true))
        await transport.releaseUnread()
        await transport.releaseContext()
        for _ in 0..<100 {
            if store.receipts.unreadThreads["chat"] != nil, store.history.timelines["chat"]?.first?.message?.thread?.reply_count == 2 { break }
            try await Task.sleep(for: .milliseconds(2))
        }
        XCTAssertEqual(store.receipts.unreadThreads["chat"]?.map(\.root_message_id), ["m2"])
        XCTAssertEqual(store.history.timelines["chat"]?.first?.message?.thread?.unread_count, 0)
        XCTAssertEqual(store.history.timelines["chat"]?.first?.message?.thread?.reply_count, 2)
    }

    func testLateTimelinePageDoesNotUndoThreadRead() async throws {
        var root = try message(1)
        root.message?.thread = ThreadSummary(reply_count: 2, unread_count: 1, latest_preview: nil, latest_at: nil, participants: [])
        let summary = UnreadThreadSummary(root_message_id: "m1", unread_count: 1, root_created_at: "now", latest_reply_at: "now")
        let page = try wireFixture(MessagePage(items: [root], unread_threads: [summary]))
        let pair = try TokenPair(access_token: "test", refresh_token: "test", user: user).responseFixture()
        let transport = HistoryTransport(pair: pair, latest: page, bridge: page)
        let store = try await authenticatedStore(transport)
        defer { store.stop() }
        store.history.replaceWindow([root], in: "chat")
        let held = expectation(description: "main page in flight")
        await transport.holdContext { held.fulfill() }
        let load = Task { await store.loadChat("chat") }
        await fulfillment(of: [held], timeout: 5)
        await store.consume(try topicEvent(2, read: true))
        await transport.releaseContext()
        await load.value
        XCTAssertEqual(store.receipts.unreadThreads["chat"], [])
        XCTAssertEqual(store.history.timelines["chat"]?.first?.message?.thread?.unread_count, 0)
    }

    func testThreadRefreshCannotRestoreRevokedChat() async throws {
        let (store, transport) = try await locatorFixture()
        defer { store.stop() }
        store.selectedID = "chat"
        store.history.replaceWindow([try message(1)], in: "chat")
        let held = expectation(description: "unread list in flight")
        await transport.holdUnread { held.fulfill() }
        await store.consume(try topicEvent(1))
        await fulfillment(of: [held], timeout: 5)
        await transport.revokeDetail()
        await store.conversationUpdates.retryAccess("chat")
        await transport.releaseUnread()
        XCTAssertTrue(store.access.revokedChats.contains("chat"))
        try await Task.sleep(for: .milliseconds(20))
        XCTAssertNil(store.receipts.unreadThreads["chat"])
        XCTAssertNil(store.history.timelines["chat"])
    }

    func testReconnectReplacesUnanchoredMoreThanOnePageGapInSingleRequestAndPagesOlderOnDemand() async throws {
        let latest = try (201...260).map { try message($0) }
        let olderPage = try (141...200).map { try message($0) }
        let pair = TokenPair(access_token: "test-access", refresh_token: "test-refresh", user: user)
        let transport = HistoryTransport(
            pair: try pair.responseFixture(),
            latest: try wireFixture(MessagePage(items: latest, next_before_message_id: "m201")),
            bridge: try wireFixture(MessagePage(items: olderPage, next_before_message_id: "m141"))
        )
        let store = try await authenticatedStore(transport)
        store.history.replaceWindow(try (1...60).map { try message($0) }, in: "chat")
        store.history.before["chat"] = "m1"
        await store.loadChat("chat")
        XCTAssertEqual(store.history.timelines["chat"]?.map(\.id), (201...260).map { "m\($0)" })
        XCTAssertEqual(store.history.before["chat"], "m201")
        let initialCursors = await transport.cursors
        XCTAssertEqual(initialCursors, [nil])

        await store.loadChat("chat", older: true)
        XCTAssertEqual(store.history.timelines["chat"]?.map(\.id), (141...260).map { "m\($0)" })
        XCTAssertEqual(store.history.before["chat"], "m141")
        let pagedCursors = await transport.cursors
        XCTAssertEqual(pagedCursors, [nil, "m201"])
        store.resetProjection()
    }

    func testLiveProcessEventsRefreshTheSelectedChatFromTheIMSnapshot() async throws {
        let pair = try TokenPair(access_token: "test", refresh_token: "test", user: user).responseFixture()
        let list = Data(#"{"items":[{"id":"chat","title":"Chat","participants":[],"direct_kind":null,"last_message_preview":null,"last_message_at":null,"participant_ids":["user"],"type":"direct","owner_id":"user","creator_id":"user","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"now"}]}"#.utf8)
        let latest = Data(#"{"items":[{"type":"message","message":{"id":"m1","conversation_id":"chat","sender":{"type":"agent","id":"agent"},"sender_user_id":"agent-user","sender_type":"agent","content":"","attachments":[],"delivery_status":"running","created_at":"now","permission_requests":[],"thinking":[{"seq":7,"text":"Observed thought"}],"reply_process":[{"item_id":"draft-wire","kind":"draft","run_id":"run","text":"Unpublished draft"},{"item_id":"handoff","kind":"segment_handoff","run_id":"next","successor_message_id":"m2"},{"item_id":"revalidation","kind":"revalidation","run_id":"next","source_messages":[],"predecessor_message_id":"m1","status":"running"}]}}],"next_before_message_id":null}"#.utf8)
        let transport = HistoryTransport(pair: pair, latest: latest, bridge: latest, list: list)
        let session = Session(baseURL: URL(string: "https://im.example.test")!, transport: transport, credentials: DiscardingCredentials(), sendAttempts: attemptStore)
        _ = try await session.login(username: "user", password: "test")
        let store = ChatStore(client: IMClient(baseURL: session.baseURL, session: session), user: user)
        defer { store.stop() }
        store.selectedID = "chat"
        let thought = Data(#"{"op":"event","event_id":10,"event_type":"thinking.segment","data":{"conversation_id":"chat","message_id":"m1","segment":{"seq":7,"text":"Observed thought"}}}"#.utf8)
        let draft = Data(#"{"op":"event","event_id":11,"event_type":"reply_process.upserted","data":{"conversation_id":"chat","message_id":"m1","item":{"item_id":"draft-wire","kind":"draft","run_id":"run","text":"Unpublished draft"}}}"#.utf8)
        for frame in [thought, draft] { await store.consume(try JSONDecoder().decode(UserEvent.self, from: frame)) }
        for _ in 0..<120 {
            if store.history.timelines["chat"]?.first?.message?.reply_process?.count == 3 { break }
            try await Task.sleep(for: .milliseconds(25))
        }
        let message = try XCTUnwrap(store.history.timelines["chat"]?.first?.message)
        XCTAssertEqual(message.thinking?.first?.text, "Observed thought")
        XCTAssertEqual(message.reply_process?.compactMap { $0["kind"].stringValue }, ["draft", "segment_handoff", "revalidation"])
    }

    func testExecutionCleanupOnReconnectDiscardsOldPagesAndRestoresReadingPosition() async throws {
        let pair = TokenPair(access_token: "test-access", refresh_token: "test-refresh", user: user)
        let list = Data(#"{"items":[{"id":"chat","title":"Chat","participants":[],"direct_kind":null,"last_message_preview":null,"last_message_at":null,"participant_ids":["user"],"type":"group","owner_id":"user","creator_id":"user","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"now","execution_cleanup_revision":2}]}"#.utf8)
        let latest = try wireFixture(MessagePage(items: [message(2)], next_before_message_id: "m2", execution_cleanup_revision: 2))
        let older = try wireFixture(MessagePage(items: [message(1)], execution_cleanup_revision: 2))
        let transport = HistoryTransport(pair: try pair.responseFixture(), latest: latest, bridge: older, list: list)
        let store = try await authenticatedStore(transport)
        var prior = try message(1)
        prior.message?.thinking = [ChatThinking(seq: 1, text: "old execution details")]
        store.history.replaceWindow([prior], in: "chat")
        store.history.before["chat"] = "old"
        store.history.recordReadingPosition("m1", in: "chat")

        await store.conversationUpdates.loadConversations()
        XCTAssertNil(store.history.timelines["chat"])
        XCTAssertNil(store.history.before["chat"])
        await store.loadChat("chat")

        XCTAssertEqual(store.history.timelines["chat"]?.map(\.id), ["m1", "m2"])
        XCTAssertNil(store.history.timelines["chat"]?.first?.message?.thinking)
        XCTAssertEqual(store.history.timelines["chat"]?.first?.message?.content, prior.message?.content)
        XCTAssertEqual(store.history.restoreReadingPositions["chat"], "m1")
        store.resetProjection()
    }

    func testLostSendResponseRequiresExplicitRetryWithSameKeyAndNoDuplicateHistory() async throws {
        let pair = TokenPair(access_token: "test", refresh_token: "test", user: user)
        let received = try message(1)
        let list = Data(#"{"items":[{"id":"chat","title":"Chat","participants":[],"direct_kind":null,"last_message_preview":null,"last_message_at":null,"participant_ids":["user"],"type":"group","owner_id":"user","creator_id":"user","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"now"}]}"#.utf8)
        let transport = LostSendTransport(pair: try pair.responseFixture(), message: try wireFixture(received.message!), page: try wireFixture(MessagePage(items: [received])), list: list)
        let store = try await authenticatedStore(transport)
        store.composer.drafts["chat"] = "message 1"
        await store.send("chat")
        XCTAssertNotNil(store.outbox.pending["chat"])
        XCTAssertNotNil(store.errors["chat"])
        XCTAssertEqual(store.optimisticTail(conversationID: "chat").count, 1)

        // History recovery and the normal send action must not silently resend.
        await store.loadChat("chat")
        XCTAssertEqual(store.history.timelines["chat"]?.map(\.id), ["m1"])
        await store.send("chat")
        let initialKeys = await transport.keys
        let timezones = await transport.timezones
        XCTAssertEqual(timezones, [TimeZone.autoupdatingCurrent.identifier])
        XCTAssertEqual(initialKeys.count, 1)
        XCTAssertFalse(initialKeys[0].isEmpty)
        store.composer.drafts["chat"] = "a newer draft"
        await store.send("chat", retry: true)
        let retryKeys = await transport.keys
        XCTAssertEqual(retryKeys, [initialKeys[0], initialKeys[0]])
        XCTAssertNil(store.outbox.pending["chat"])
        XCTAssertEqual(store.composer.drafts["chat"], "a newer draft")
        XCTAssertEqual(store.history.timelines["chat"]?.map(\.id), ["m1"])
        store.resetProjection()
    }

    func testFailedUploadBlocksNormalSendAndTextOnlyKeepsEveryAttachment() async throws {
        let (store, transport) = try await makeUploadStore(statuses: [503, 200])
        store.composer.drafts["chat"] = "text stays available"
        store.uploads.attachments["chat"] = [ChatAttachment(url: "/im/v1/uploads/already-uploaded")]
        await store.media.addUpload("chat", data: Data("retry me".utf8), name: "failed.txt", type: "text/plain")
        let uploadID = try XCTUnwrap(store.uploads.uploadDrafts["chat"]?.first?.id)
        XCTAssertNotNil(store.uploads.uploadDrafts["chat"]?.first?.error)
        await store.send("chat")
        let blocked = await transport.sentFiles
        XCTAssertTrue(blocked.isEmpty)
        XCTAssertEqual(store.composer.drafts["chat"], "text stays available")
        await store.send("chat", textOnly: true)
        let textOnly = await transport.sentFiles
        XCTAssertEqual(textOnly, [[]])
        XCTAssertEqual(store.composer.drafts["chat"], "")
        XCTAssertEqual(store.uploads.attachments["chat"]?.map(\.id), ["/im/v1/uploads/already-uploaded"])
        XCTAssertEqual(store.uploads.uploadDrafts["chat"]?.first?.id, uploadID)
        await store.media.retryUpload("chat", uploadID: uploadID)
        XCTAssertTrue(store.uploads.uploadDrafts["chat"]?.isEmpty == true)
        XCTAssertEqual(store.uploads.attachments["chat"]?.count, 2)
        let bytes = await transport.uploadBodies
        XCTAssertEqual(bytes, [Data("retry me".utf8), Data("retry me".utf8)])
        store.resetProjection()
    }

    func testUploadRetryWaitsForRetryAfterThenKeepsFileUntilSuccess() async throws {
        let (store, transport) = try await makeUploadStore(statuses: [429, 200])
        await store.media.addUpload("chat", data: Data("cooldown".utf8), name: "cooldown.txt", type: "text/plain")
        let uploadID = try XCTUnwrap(store.uploads.uploadDrafts["chat"]?.first?.id)
        let retryAt = try XCTUnwrap(store.uploads.uploadDrafts["chat"]?.first?.retryAt)
        XCTAssertGreaterThan(retryAt.timeIntervalSinceNow, 15)
        await store.media.retryUpload("chat", uploadID: uploadID)
        let waiting = await transport.uploadBodies
        XCTAssertEqual(waiting.count, 1)
        store.uploads.uploadDrafts["chat"]?[0].retryAt = .distantPast
        await store.media.retryUpload("chat", uploadID: uploadID)
        let retried = await transport.uploadBodies
        XCTAssertEqual(retried.count, 2)
        XCTAssertTrue(store.uploads.uploadDrafts["chat"]?.isEmpty == true)
        XCTAssertEqual(store.uploads.attachments["chat"]?.count, 1)
        store.resetProjection()
    }

    func testUploadFinishedAfterStoreClearCannotRestorePrivateDraft() async throws {
        let (store, transport) = try await makeUploadStore(statuses: [200], gated: true)
        let task = Task { await store.media.addUpload("chat", data: Data("private".utf8), name: "private.txt", type: "text/plain") }
        await transport.waitForUpload()
        store.resetProjection()
        await transport.releaseUpload()
        await task.value
        XCTAssertTrue(store.uploads.attachments.isEmpty)
        XCTAssertTrue(store.uploads.uploadDrafts.isEmpty)
        XCTAssertTrue(store.inbox.conversations.isEmpty)
    }

    func testUploadCompletesWhenRealtimeStopsForBackground() async throws {
        for status in [200, 503] {
            let (store, transport) = try await makeUploadStore(statuses: [status], gated: true)
            let task = Task { await store.media.addUpload("chat", data: Data("background".utf8), name: "background.txt", type: "text/plain") }
            await transport.waitForUpload()
            store.stop()
            await transport.releaseUpload()
            await task.value
            if status == 200 {
                XCTAssertTrue(store.uploads.uploadDrafts["chat"]?.isEmpty == true)
                XCTAssertEqual(store.uploads.attachments["chat"]?.count, 1)
            } else {
                XCTAssertEqual(store.uploads.uploadDrafts["chat"]?.first?.uploading, false)
                XCTAssertNotNil(store.uploads.uploadDrafts["chat"]?.first?.error)
            }
            store.resetProjection()
        }
    }

    func testTaskReferenceThreadDraftFallbackAndLifecycleCleanup() async throws {
        let pair = try TokenPair(access_token: "test", refresh_token: "test", user: user).responseFixture()
        let transport = HistoryTransport(pair: pair, latest: Data(#"{"items":[],"has_more":false}"#.utf8), bridge: Data(#"{"items":[],"has_more":false}"#.utf8))
        let store = try await authenticatedStore(transport)
        defer { store.stop() }

        // 1. Live thread root already in timeline keeps reference draft in threadDrafts.
        store.history.replaceWindow([try message(1)], in: "chat")
        store.prepareTaskReference(conversationID: "chat", text: "Ref [Task A](/tasks/tg_1)", threadRootID: "m1")
        XCTAssertEqual(store.composer.threadDraft(conversationID: "chat", rootMessageID: "m1"), "Ref [Task A](/tasks/tg_1)")
        XCTAssertEqual(store.composer.drafts["chat"] ?? "", "")
        let resolvedLive = await store.resolvePendingThreadRoot(conversationID: "chat")
        XCTAssertEqual(resolvedLive?.id, "m1")
        XCTAssertEqual(store.composer.threadDraft(conversationID: "chat", rootMessageID: "m1"), "Ref [Task A](/tasks/tg_1)")
        XCTAssertEqual(store.composer.drafts["chat"] ?? "", "")

        // 2. Stale/deleted thread root fails to resolve and gracefully falls back to main composer draft.
        store.prepareTaskReference(conversationID: "chat", text: "Ref [Task B](/tasks/tg_2)", threadRootID: "deleted_root")
        XCTAssertEqual(store.composer.threadDraft(conversationID: "chat", rootMessageID: "deleted_root"), "Ref [Task B](/tasks/tg_2)")
        let resolvedStale = await store.resolvePendingThreadRoot(conversationID: "chat")
        XCTAssertNil(resolvedStale)
        XCTAssertNil(store.pendingThreadTarget)
        XCTAssertEqual(store.composer.threadDraft(conversationID: "chat", rootMessageID: "deleted_root"), "")
        XCTAssertEqual(store.composer.drafts["chat"], "Ref [Task B](/tasks/tg_2)")

        // 3. resetProjection clears threadDrafts as well as main drafts (R2-R1).
        store.composer.setThreadDraft(conversationID: "chat", rootMessageID: "m1", text: "Keep before reset")
        store.composer.setThreadDraft(conversationID: "other", rootMessageID: "m2", text: "Other chat thread draft")
        store.resetProjection()
        XCTAssertTrue(store.composer.threadDrafts.isEmpty)
        XCTAssertTrue(store.composer.drafts.isEmpty)

        // 4. Revoked conversation membership clears only that conversation's threadDrafts (R2-R1).
        let revokedStore = try await makeStore(detail: Data("{}".utf8), detailStatus: 404)
        revokedStore.composer.setThreadDraft(conversationID: "chat", rootMessageID: "m1", text: "Private thread draft")
        revokedStore.composer.setThreadDraft(conversationID: "other", rootMessageID: "m2", text: "Still valid")
        let event = try JSONDecoder().decode(UserEvent.self, from: Data(#"{"op":"event","event_type":"conversation.membership_changed","data":{"conversation_id":"chat"}}"#.utf8))
        await revokedStore.consume(event)
        await revokedStore.conversationUpdates.loadConversations()
        XCTAssertEqual(revokedStore.composer.threadDraft(conversationID: "chat", rootMessageID: "m1"), "")
        XCTAssertEqual(revokedStore.composer.threadDraft(conversationID: "other", rootMessageID: "m2"), "Still valid")
        revokedStore.resetProjection()

        // 5. In-flight resolvePendingThreadRoot cancelled by SwiftUI .task restart keeps target and thread draft intact (F1).
        let cancelTransport = HistoryTransport(pair: pair, latest: Data(#"{"items":[],"has_more":false}"#.utf8), bridge: Data(#"{"items":[],"has_more":false}"#.utf8))
        let cancelStore = try await authenticatedStore(cancelTransport)
        defer { cancelStore.stop() }
        var startedCancel = false
        await cancelTransport.holdContext { startedCancel = true }
        cancelStore.prepareTaskReference(conversationID: "chat", text: "Ref [Task C](/tasks/tg_3)", threadRootID: "remote_root")
        let inFlight = Task { await cancelStore.resolvePendingThreadRoot(conversationID: "chat") }
        for _ in 0..<40 where !startedCancel { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(startedCancel)
        inFlight.cancel()
        await cancelTransport.releaseContext()
        let cancelledResult = await inFlight.value
        XCTAssertNil(cancelledResult)
        XCTAssertEqual(cancelStore.pendingThreadTarget?.rootMessageID, "remote_root")
        XCTAssertEqual(cancelStore.composer.threadDraft(conversationID: "chat", rootMessageID: "remote_root"), "Ref [Task C](/tasks/tg_3)")
        XCTAssertEqual(cancelStore.composer.drafts["chat"] ?? "", "")

        // 6. resetProjection() during an in-flight stale root lookup never leaks fallbackDraft into fresh state (F1).
        var startedReset = false
        await cancelTransport.holdContext { startedReset = true }
        let resetInFlight = Task { await cancelStore.resolvePendingThreadRoot(conversationID: "chat") }
        for _ in 0..<40 where !startedReset { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(startedReset)
        cancelStore.resetProjection()
        await cancelTransport.releaseContext()
        _ = await resetInFlight.value
        XCTAssertNil(cancelStore.pendingThreadTarget)
        XCTAssertTrue(cancelStore.composer.drafts.isEmpty)
        XCTAssertTrue(cancelStore.composer.threadDrafts.isEmpty)
    }

    func testInvalidatedPermissionRequestDecodesReasonAndPassesNativeHTTPValidation() throws {
        let payload = Data(#"{"items":[{"type":"message","message":{"id":"m-inv","conversation_id":"chat","sender":{"type":"agent","id":"agent"},"sender_user_id":"agent-user","sender_type":"agent","content":"interrupted","attachments":[],"delivery_status":"failed","created_at":"2026-12-05T15:21:15.556Z","permission_requests":[{"request_id":"req-1","tool_name":"bash","tool_input":{"command":"ls"},"question":"Allow bash?","options":[{"id":"allow_once","label":"Allow once","description":"Allow"}],"status":"invalidated","reason":"agent_disabled"},{"request_id":"req-2","tool_name":"bash","tool_input":{"command":"pwd"},"question":"Allow pwd?","options":[{"id":"allow_once","label":"Allow once","description":"Allow"}],"status":"submitted","decision":"allow_once","decided_by":"u1","reason":null}]}}],"next_before_message_id":null}"#.utf8)
        XCTAssertTrue(IMNativeValidator.shared.accepts(payload, operation: .chatListMessages, reply: true, status: 200))
        let page = try JSONDecoder().decode(MessagePage.self, from: payload)
        let permissions = try XCTUnwrap(page.items.first?.message?.permission_requests)
        XCTAssertEqual(permissions.count, 2)
        XCTAssertEqual(permissions[0].status, "invalidated")
        XCTAssertEqual(permissions[0].reason, "agent_disabled")
        XCTAssertEqual(permissions[1].status, "submitted")
        XCTAssertNil(permissions[1].reason)
    }

    func testDraftPhotoOptimisticSendUploadsInBubbleAndCachesLocalImage() async throws {
        let (store, transport) = try await makeUploadStore(statuses: [200], gated: true)
        defer { store.resetProjection() }
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: 8, height: 8))
        let jpeg = try XCTUnwrap(renderer.image { ctx in
            UIColor.systemPurple.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 8, height: 8))
        }.jpegData(compressionQuality: 0.9))

        let photoID = try XCTUnwrap(store.media.addDraftPhoto("chat", data: jpeg, fileName: "photo-1.jpg", contentType: "image/jpeg"))
        XCTAssertEqual(store.uploads.draftPhotos["chat"]?.map(\.id), [photoID])
        XCTAssertTrue(store.hasMainDraftConflict("chat"))
        XCTAssertTrue(store.hasComposeConflict("chat", text: "other"))

        await transport.waitForUpload()
        store.composer.drafts["chat"] = "看看这张图"
        // Sending while pre-upload is still in flight releases the composer at 0ms and moves photo into the bubble.
        let key = try XCTUnwrap(store.enqueueSend("chat"))
        XCTAssertEqual(store.composer.drafts["chat"], "")
        XCTAssertNil(store.uploads.draftPhotos["chat"])
        let bubble = try XCTUnwrap(store.outbox.optimisticMessages.first { $0.key == key })
        XCTAssertEqual(bubble.pendingPhotos.map(\.id), [photoID])
        XCTAssertNil(bubble.draft.requestBody)

        await transport.releaseUpload()
        for _ in 0..<80 where store.outbox.optimisticMessages.contains(where: { $0.key == key }) {
            try await Task.sleep(for: .milliseconds(25))
        }
        let sentFiles = await transport.sentFiles
        XCTAssertEqual(sentFiles.count, 1)
        XCTAssertEqual(sentFiles.first?.count, 1)
        let uploadedURL = try XCTUnwrap(sentFiles.first?.first)
        XCTAssertNotNil(store.uploads.localMediaImages.image(for: uploadedURL))
    }

    func testFailedDraftPhotoPreservesUploadedSiblingSurvivesReloadAndRetries() async throws {
        // First upload succeeds (quiet pre-upload for photo 1), second fails (503 during pre-upload + 503 on send),
        // then succeeds on bubble retry.
        let (store, transport) = try await makeUploadStore(statuses: [200, 503, 503, 200])
        defer { store.resetProjection() }
        let jpeg = Data("fake-jpeg-bytes".utf8)

        _ = try XCTUnwrap(store.media.addDraftPhoto("chat", data: jpeg, fileName: "p1.jpg", contentType: "image/jpeg"))
        // Wait for photo 1 quiet pre-upload to settle.
        for _ in 0..<60 where store.uploads.draftPhotos["chat"]?.first?.uploaded == nil {
            try await Task.sleep(for: .milliseconds(20))
        }
        let p2 = try XCTUnwrap(store.media.addDraftPhoto("chat", data: jpeg, fileName: "p2.jpg", contentType: "image/jpeg"))
        // Wait for photo 2 quiet pre-upload to fail silently (must NOT set errors["chat"] or drop photo 2).
        for _ in 0..<60 {
            let count = await transport.uploadBodies.count
            if count >= 2 { break }
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertNil(store.errors["chat"])
        XCTAssertEqual(store.uploads.draftPhotos["chat"]?.count, 2)

        // Send now: photo 1 already uploaded, photo 2 fails 503 in Phase 1 -> bubble becomes failedRetryable with requestBody == nil.
        let key = try XCTUnwrap(store.enqueueSend("chat"))
        for _ in 0..<80 where store.outbox.optimisticMessages.first(where: { $0.key == key })?.state != .failedRetryable {
            try await Task.sleep(for: .milliseconds(25))
        }
        let failed = try XCTUnwrap(store.outbox.optimisticMessages.first { $0.key == key })
        XCTAssertEqual(failed.state, .failedRetryable)
        XCTAssertNil(failed.draft.requestBody)
        XCTAssertEqual(failed.failedPhotoIDs, [p2])
        XCTAssertEqual(failed.pendingPhotos.first?.uploaded?.url, "/im/v1/uploads/new")

        // recoverPending / reloadPending must preserve unpersisted failed photo bubbles without wiping them.
        await store.recoverPending("chat")
        XCTAssertEqual(store.outbox.optimisticMessages.first(where: { $0.key == key })?.state, .failedRetryable)

        // Retry only uploads photo 2 (4 total upload calls: p1 ok, p2 pre-upload fail, p2 send fail, p2 retry ok)
        // and delivers both attachments in order.
        store.retryOptimistic(key)
        for _ in 0..<80 where store.outbox.optimisticMessages.contains(where: { $0.key == key }) {
            try await Task.sleep(for: .milliseconds(25))
        }
        let uploadCount = await transport.uploadBodies.count
        XCTAssertEqual(uploadCount, 4)
        let sentFiles = await transport.sentFiles
        XCTAssertEqual(sentFiles, [["/im/v1/uploads/new", "/im/v1/uploads/new"]])
    }

    func testCancelOptimisticPhotoUploadDoesNotStallQueuedFollowUpMessage() async throws {
        let (store, transport) = try await makeUploadStore(statuses: [200], gated: true)
        defer { store.resetProjection() }
        let jpeg = Data("photo-bytes".utf8)

        _ = try XCTUnwrap(store.media.addDraftPhoto("chat", data: jpeg, fileName: "p1.jpg", contentType: "image/jpeg"))
        await transport.waitForUpload()
        let photoKey = try XCTUnwrap(store.enqueueSend("chat"))

        // Queue a second plain-text message behind the uploading photo bubble.
        store.composer.drafts["chat"] = "follow up text"
        let followUpKey = try XCTUnwrap(store.enqueueSend("chat"))

        // Cancel the uploading photo bubble; follow-up message must drain cleanly.
        store.cancelOptimistic(photoKey)
        await transport.releaseUpload()
        XCTAssertFalse(store.outbox.optimisticMessages.contains(where: { $0.key == photoKey }))

        for _ in 0..<80 where store.outbox.optimisticMessages.contains(where: { $0.key == followUpKey }) {
            try await Task.sleep(for: .milliseconds(25))
        }
        let sentFiles = await transport.sentFiles
        XCTAssertEqual(sentFiles, [[]])
    }

    func testTextOnlySendPreservesDraftPhotosAndRevocationClearsCache() async throws {
        let (store, _) = try await makeUploadStore(statuses: [503, 403])
        defer { store.resetProjection() }
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: 4, height: 4))
        let img = renderer.image { _ in }
        store.uploads.localMediaImages.store(img, for: "/im/v1/uploads/cached", conversationID: "chat")

        let pid = try XCTUnwrap(store.media.addDraftPhoto("chat", data: Data("img".utf8), fileName: "p.jpg", contentType: "image/jpeg"))
        store.composer.drafts["chat"] = "just text"
        await store.send("chat", textOnly: true)
        XCTAssertEqual(store.uploads.draftPhotos["chat"]?.map(\.id), [pid])

        store.media.removeDraftPhoto("chat", photoID: pid)
        XCTAssertNil(store.uploads.draftPhotos["chat"])
        XCTAssertNotNil(store.uploads.localMediaImages.image(for: "/im/v1/uploads/cached"))

        // Trigger a real 403 upload response so ChatStore revokes the conversation and evicts cached images.
        _ = try XCTUnwrap(store.media.addDraftPhoto("chat", data: Data("img2".utf8), fileName: "p2.jpg", contentType: "image/jpeg"))
        for _ in 0..<60 where store.uploads.localMediaImages.image(for: "/im/v1/uploads/cached") != nil {
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertNil(store.uploads.draftPhotos["chat"])
        XCTAssertNil(store.uploads.localMediaImages.image(for: "/im/v1/uploads/cached"))
        XCTAssertNotNil(store.errors["chat"])
    }

    func testReeditAfterPhase2NonRetryableFailureDeduplicatesPhotosAndResetsExpiredResourceURLs() async throws {
        // Case A: reply_target_not_found in Phase 2 keeps PDF in attachments and photo ONLY in draftPhotos (no duplicate on resend).
        let (storeA, transportA) = try await makeUploadStore(
            statuses: [200],
            messageOutcomes: [(404, Data(#"{"detail":"reply target not found"}"#.utf8))]
        )
        defer { storeA.resetProjection() }
        let pdf = ChatAttachment(url: "/im/v1/uploads/doc.pdf", content_type: "application/pdf", file_name: "doc.pdf")
        storeA.uploads.attachments["chat"] = [pdf]
        storeA.setReply("chat", ChatReply(
            message_id: "gone-msg",
            sender: ActorRef(type: "user", id: "user", display_name: "User"),
            content: "old quote",
            attachments: []
        ))
        _ = try XCTUnwrap(storeA.media.addDraftPhoto("chat", data: Data("photo-a".utf8), fileName: "a.jpg", contentType: "image/jpeg"))
        for _ in 0..<60 where storeA.uploads.draftPhotos["chat"]?.first?.uploaded == nil {
            try await Task.sleep(for: .milliseconds(20))
        }
        storeA.composer.drafts["chat"] = "with pdf and photo"
        let keyA = try XCTUnwrap(storeA.enqueueSend("chat"))
        for _ in 0..<80 where storeA.outbox.optimisticMessages.first(where: { $0.key == keyA })?.state != .failedNonRetryable {
            try await Task.sleep(for: .milliseconds(25))
        }
        storeA.applyReeditToMainComposer(keyA)
        XCTAssertEqual(storeA.uploads.attachments["chat"]?.map(\.url), ["/im/v1/uploads/doc.pdf"])
        XCTAssertEqual(storeA.uploads.draftPhotos["chat"]?.count, 1)
        XCTAssertEqual(storeA.uploads.draftPhotos["chat"]?.first?.uploaded?.url, "/im/v1/uploads/new")
        XCTAssertNil(storeA.composer.replies["chat"])
        // Resend must send [pdf, photo] once (2 attachments, NOT 3).
        await storeA.send("chat")
        let sentA = await transportA.sentFiles
        XCTAssertEqual(sentA.last, ["/im/v1/uploads/doc.pdf", "/im/v1/uploads/new"])

        // Case B: resource_not_found in Phase 2 resets uploaded receipt to nil and re-uploads local photo bytes on resend.
        let (storeB, transportB) = try await makeUploadStore(
            statuses: [200, 200],
            messageOutcomes: [(404, Data(#"{"detail":"resource not found"}"#.utf8))]
        )
        defer { storeB.resetProjection() }
        _ = try XCTUnwrap(storeB.media.addDraftPhoto("chat", data: Data("photo-b".utf8), fileName: "b.jpg", contentType: "image/jpeg"))
        for _ in 0..<60 where storeB.uploads.draftPhotos["chat"]?.first?.uploaded == nil {
            try await Task.sleep(for: .milliseconds(20))
        }
        let keyB = try XCTUnwrap(storeB.enqueueSend("chat"))
        for _ in 0..<80 where storeB.outbox.optimisticMessages.first(where: { $0.key == keyB })?.state != .failedNonRetryable {
            try await Task.sleep(for: .milliseconds(25))
        }
        storeB.applyReeditToMainComposer(keyB)
        XCTAssertTrue(storeB.uploads.attachments["chat"]?.isEmpty ?? true)
        XCTAssertEqual(storeB.uploads.draftPhotos["chat"]?.count, 1)
        // Fresh re-upload should run automatically or on resend, bringing total uploadBodies to 2.
        await storeB.send("chat")
        let uploadsB = await transportB.uploadBodies.count
        XCTAssertEqual(uploadsB, 2)
        let sentB = await transportB.sentFiles
        XCTAssertEqual(sentB.last, ["/im/v1/uploads/new"])
    }

    private func makeUploadStore(statuses: [Int], gated: Bool = false, messageOutcomes: [(Int, Data)] = []) async throws -> (ChatStore, UploadTransport) {
        let pair = TokenPair(access_token: "test", refresh_token: "test", user: user)
        let list = Data(#"{"items":[{"id":"chat","title":"Chat","participants":[],"direct_kind":null,"last_message_preview":null,"last_message_at":null,"participant_ids":["user"],"type":"group","owner_id":"user","creator_id":"user","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"now"}]}"#.utf8)
        let transport = UploadTransport(pair: try pair.responseFixture(), message: try wireFixture(message(1).message!), list: list, statuses: statuses, gated: gated, messageOutcomes: messageOutcomes)
        let store = try await authenticatedStore(transport)
        await store.conversationUpdates.loadConversations()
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
    var messageOutcomes: [(Int, Data)]
    let gated: Bool
    var uploadBodies: [Data] = []
    var sentFiles: [[String]] = []
    private var started = false
    private var startWaiter: CheckedContinuation<Void, Never>?
    private var release: CheckedContinuation<Void, Never>?
    init(pair: Data, message: Data, list: Data, statuses: [Int], gated: Bool, messageOutcomes: [(Int, Data)] = []) {
        self.pair = pair; self.message = message; self.list = list; self.statuses = statuses; self.gated = gated; self.messageOutcomes = messageOutcomes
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
            if !messageOutcomes.isEmpty {
                let outcome = messageOutcomes.removeFirst()
                status = outcome.0
                body = outcome.1
            } else {
                body = message
            }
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
private actor HistoryTransport: HTTPTransport {
    let pair: Data; let latest: Data; let bridge: Data; let list: Data
    var cursors: [String?] = []
    var listReads = 0
    var pagedResponses: [String?: Data] = [:]
    func setPagedResponses(_ values: [String?: Data]) { pagedResponses = values }
    var receiptBatches: [[String]] = []
    var detail: Data?
    var detailStatus = 200
    private var unreadGate: (@Sendable () -> Void)?
    private var heldUnread: CheckedContinuation<Void, Never>?
    var unreadReads = 0
    func holdUnread(_ started: @escaping @Sendable () -> Void) { unreadGate = started }
    func releaseUnread() { heldUnread?.resume(); heldUnread = nil }

    var locationReads: [String] = []
    private var locationResponses: [String: Data] = [:]
    func setLocationResponses(_ values: [String: Data]) { locationResponses = values }
    private var onContext: (@Sendable () -> Void)?
    private var heldPage: CheckedContinuation<Void, Never>?
    func holdContext(_ started: @escaping @Sendable () -> Void) { onContext = started }
    func releaseContext() { heldPage?.resume(); heldPage = nil }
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
        else if url.path == "/im/v1/conversations" {
            listReads += 1
            body = list
        }
        else if url.path == "/im/v1/message-receipts" {
            let payload = try JSONDecoder().decode([String: [String]].self, from: request.httpBody ?? Data())
            receiptBatches.append(payload["message_ids"] ?? [])
            let status = receiptBatches.count == 1 ? 503 : 200
            return (Data(#"{"ok":true}"#.utf8), HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: [:])!)
        }
        else if url.path == "/im/v1/conversations/chat", let detail {
            return (detailStatus == 200 ? detail : Data(#"{"detail":"not found"}"#.utf8), HTTPURLResponse(url: url, statusCode: detailStatus, httpVersion: nil, headerFields: [:])!)
        }
        else if url.path.hasSuffix("/unread-threads") {
            unreadReads += 1
            body = Data("""
            {"unread_threads":[
              {"root_message_id":"m1","unread_count":\(unreadReads),"root_created_at":"now","latest_reply_at":"now"},
              {"root_message_id":"m2","unread_count":1,"root_created_at":"now","latest_reply_at":"now"}
            ]}
            """.utf8)
            if let started = unreadGate {
                unreadGate = nil
                await withCheckedContinuation { heldUnread = $0; started() }
            }
        }

        else if url.path.hasPrefix("/im/v1/conversations/chat/messages/") {
            let key = String(url.path.dropFirst("/im/v1/conversations/chat/messages/".count)) + (url.query.map { "?" + $0 } ?? "")
            locationReads.append(key)
            if let started = onContext {
                onContext = nil
                await withCheckedContinuation { heldPage = $0; started() }
            }
            guard let response = locationResponses[key] else { throw URLError(.badURL) }
            body = response
        }
        else {
            if url.path.hasSuffix("/messages"), let started = onContext {
                onContext = nil
                await withCheckedContinuation { heldPage = $0; started() }
            }
            let cursor = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "before_message_id" }?.value
            cursors.append(cursor)
            if let mapped = pagedResponses[cursor] {
                body = mapped
            } else {
                body = cursor == nil ? latest : bridge
            }
        }
        return (body, HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: [:])!)
    }
}

extension ChatStateTests {
    func testSharedUpdateWaitSurvivesEchoRefreshAndRecovery() async throws {
        struct Step: Decodable {
            let step: String
            let snapshot: [String: String?]
            let zh: String?
            let en: String?
        }
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "message-update-wait", withExtension: "json"))
        let steps = try JSONDecoder().decode([Step].self, from: Data(contentsOf: url))
        let transport = StubTransport(pair: try TokenPair(access_token: "test", refresh_token: "test", user: user).responseFixture())
        let store = try await authenticatedStore(transport)
        defer { store.stop() }
        store.selectedID = "chat"
        store.connection = .online
        let chat = Data(#"{"id":"chat","title":"Chat","participants":[],"direct_kind":null,"last_message_preview":null,"last_message_at":null,"participant_ids":["user"],"type":"direct","owner_id":"user","creator_id":"user","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"now"}"#.utf8)
        await transport.setList(Data(#"{"items":["#.utf8) + chat + Data("]}".utf8))
        store.inbox.projectList([try JSONDecoder().decode(Conversation.self, from: chat)])
        let base: [String: Any] = ["id":"m1", "conversation_id":"chat", "sender":["type":"user","id":"user"],
            "sender_user_id":"user", "sender_type":"user", "content":"hello", "attachments":[],
            "delivery_status":"pending", "created_at":"2026-12-24T00:00:00Z", "permission_requests":[]]
        for (index, step) in steps.enumerated() {
            var fields = base
            for (key, value) in step.snapshot { fields[key] = value as Any? ?? NSNull() }
            let message = try JSONDecoder().decode(ChatMessage.self, from: JSONSerialization.data(withJSONObject: fields))
            let page = try JSONSerialization.data(withJSONObject: ["items":[["type":"message", "message":fields]], "next_before_message_id":NSNull()] as [String:Any])
            await transport.setMessages(page)
            switch step.step {
            case "ordinary-offline", "send":
                // First the WS echo, then HTTP confirmation of that same id with the wait reason.
                await store.convergeOptimistic(key: "same-send", message: message, cleanupRevision: 0)
            case "reconnect":
                await store.loadChat("chat")
            default:
                let reads = await transport.messageReadCount()
                let event = UserEvent(op: "event", event_type: "node.update_wait_changed", event_id: index + 1,
                                      conversation_id: "chat", data: .object(["conversation_id": .string("chat"), "message_id": .string("m1")]))
                await store.consume(event)
                for _ in 0..<80 {
                    if await transport.messageReadCount() > reads,
                       store.history.timelines["chat"]?.first?.message?.update_wait == message.update_wait { break }
                    try await Task.sleep(for: .milliseconds(25))
                }
                let after = await transport.messageReadCount()
                XCTAssertGreaterThan(after, reads)
            }
            let items = try XCTUnwrap(store.history.timelines["chat"])
            XCTAssertEqual(items.map(\.id), ["m1"])
            let expected = step.zh.map { L($0, step.en!) }
            XCTAssertEqual(items.first?.message?.update_wait?.notice, expected, step.step)
        }
        let paths = await transport.postPaths()
        XCTAssertFalse(paths.contains("/im/v1/conversations/chat/messages"))
    }

    func testEphemeralReceiptsRefreshCurrentWaitWithoutWorkSubscription() async throws {
        let pair = try TokenPair(access_token: "test", refresh_token: "test", user: user).responseFixture()
        let transport = StubTransport(pair: pair)
        let store = try await authenticatedStore(transport)
        defer { store.stop() }
        store.selectedID = "chat"
        store.connection = .online
        store.inbox.projectList([try JSONDecoder().decode(Conversation.self, from: Data(#"{"id":"chat","title":"Chat","participants":[],"participant_ids":["user"],"type":"direct","owner_id":"user","creator_id":"user","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"now"}"#.utf8))])
        let message = #""id":"m1","conversation_id":"chat","sender":{"type":"user","id":"user"},"sender_user_id":"user","sender_type":"user","content":"hello","attachments":[],"delivery_status":"sent","created_at":"now","permission_requests":[],"agent_handling":"thinking""#
        let event = UserEvent(op: "event", event_type: "message.receipts_changed", data: .object(["conversation_id": .string("chat")]))
        for (index, wait) in [#","agent_wait":{"kind":"quiet","since_ms":1000,"server_ms":62000}"#, ""].enumerated() {
            await transport.setMessages(Data(#"{"items":[{"type":"message","message":{\#(message)\#(wait)}}],"next_before_message_id":null}"#.utf8))
            await store.consume(event)
            for _ in 0..<80 {
                if await transport.messageReadCount() > index, (store.currentWait != nil) == (index == 0) { break }
                try await Task.sleep(for: .milliseconds(25))
            }
            let reads = await transport.messageReadCount()
            XCTAssertEqual(reads, index + 1)
            XCTAssertEqual(store.currentWait?.messageID, index == 0 ? "m1" : nil)
            XCTAssertNil(store.history.timelines["chat"]?.first?.message?.agent_wait)
        }
    }

    func testUnanchoredGapReplacesSQLiteWindowAndPreservesOlderNeedsNetwork() async throws {
        let tempRoot = FileManager.default.temporaryDirectory.appendingPathComponent("perf1051-gap-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tempRoot) }
        let baseURL = URL(string: "https://im.example.test")!
        let partition = ChatPartition(origin: baseURL, userID: user.id)
        let location = ChatStorageLocation.directory(tempRoot.appendingPathComponent("db", isDirectory: true))
        let repository = try ChatRepository.open(partition, location: location, legacyAttemptRoot: tempRoot.appendingPathComponent("legacy"))
        let chatJSON = Data(#"{"id":"chat","title":"Chat","participants":[],"direct_kind":null,"last_message_preview":null,"last_message_at":null,"participant_ids":["user"],"type":"group","owner_id":"user","creator_id":"user","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"now"}"#.utf8)
        let chat = try JSONDecoder().decode(Conversation.self, from: chatJSON)
        let seedContext = try await repository.writeContext()
        _ = try await repository.applySnapshot([chat], maxEventID: 1, snapshotSeq: seedContext.snapshotSeq + 1, write: seedContext)
        let pageContext = try await repository.writeContext()
        _ = try await repository.applyPage("chat", items: try (1...60).map { try message($0) }, hasEarlierMessages: false, write: pageContext)

        let latest = try (201...260).map { try message($0) }
        let pair = TokenPair(access_token: "test", refresh_token: "test", user: user)
        let transport = HistoryTransport(
            pair: try pair.responseFixture(),
            latest: try wireFixture(MessagePage(items: latest, next_before_message_id: "m201")),
            bridge: Data()
        )
        let store = try await authenticatedStore(transport)
        defer {
            store.stop()
            Task { try? await repository.close() }
        }
        store.storage = .ready(repository)
        store.inbox.projectList([chat])
        await store.loadChat("chat")

        let cursors = await transport.cursors
        XCTAssertEqual(cursors, [nil])
        XCTAssertEqual(store.history.timelines["chat"]?.map(\.id), (201...260).map { "m\($0)" })
        XCTAssertEqual(store.history.before["chat"], "m201")
        let cached = try await repository.timeline("chat")
        let cachedIDs = cached.items.map(\.id)
        XCTAssertEqual(cachedIDs, (201...260).map { "m\($0)" })
        XCTAssertTrue(cached.olderNeedsNetwork)
    }

    func testAnchoredReadingPositionBridgesUpToMaxPageCapWithoutUnboundedWaterfall() async throws {
        let pair = TokenPair(access_token: "test-access", refresh_token: "test-refresh", user: user)
        let list = Data(#"{"items":[{"id":"chat","title":"Chat","participants":[],"direct_kind":null,"last_message_preview":null,"last_message_at":null,"participant_ids":["user"],"type":"group","owner_id":"user","creator_id":"user","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"now","execution_cleanup_revision":2}]}"#.utf8)
        var pages: [String?: Data] = [:]
        // 8 pages of 60 messages each (m1..m480); m1 sits 7 bridge pages back, exceeding maxReadingPositionBridgePages (5).
        for pageIndex in 0..<8 {
            let upper = 480 - pageIndex * 60
            let lower = upper - 59
            let cursorKey: String? = pageIndex == 0 ? nil : "m\(upper + 1)"
            let nextBefore: String? = lower > 1 ? "m\(lower)" : nil
            let items = try (lower...upper).map { try message($0) }
            pages[cursorKey] = try wireFixture(MessagePage(items: items, next_before_message_id: nextBefore, execution_cleanup_revision: 2))
        }
        let transport = HistoryTransport(pair: try pair.responseFixture(), latest: pages[nil]!, bridge: Data(), list: list)
        await transport.setPagedResponses(pages)
        let store = try await authenticatedStore(transport)
        defer { store.stop() }
        store.history.replaceWindow([try message(1)], in: "chat")
        store.history.recordReadingPosition("m1", in: "chat")

        await store.conversationUpdates.loadConversations()
        await store.loadChat("chat")

        let cursors = await transport.cursors
        XCTAssertEqual(cursors.count, 1 + ChatStore.maxReadingPositionBridgePages)
        XCTAssertEqual(cursors, [nil, "m421", "m361", "m301", "m241", "m181"])
        XCTAssertNil(store.history.restoreReadingPositions["chat"])
        XCTAssertEqual(store.history.timelines["chat"]?.first?.id, "m121")
        XCTAssertEqual(store.history.timelines["chat"]?.last?.id, "m480")
        XCTAssertEqual(store.history.before["chat"], "m121")
    }

    func testPureStreamingDeltasSkipConversationListRefetchAndCoalesceSQLiteCursorWrites() async throws {
        let tempRoot = FileManager.default.temporaryDirectory.appendingPathComponent("perf1051-stream-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tempRoot) }
        let baseURL = URL(string: "https://im.example.test")!
        let partition = ChatPartition(origin: baseURL, userID: user.id)
        let location = ChatStorageLocation.directory(tempRoot.appendingPathComponent("db", isDirectory: true))
        let repository = try ChatRepository.open(partition, location: location, legacyAttemptRoot: tempRoot.appendingPathComponent("legacy"))

        let pair = try TokenPair(access_token: "test", refresh_token: "test", user: user).responseFixture()
        let list = Data(#"{"items":[{"id":"chat","title":"Chat","participants":[],"direct_kind":null,"last_message_preview":null,"last_message_at":null,"participant_ids":["user"],"type":"direct","owner_id":"user","creator_id":"user","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"now"}]}"#.utf8)
        let latest = try wireFixture(MessagePage(items: [try message(1)]))
        let transport = HistoryTransport(pair: pair, latest: latest, bridge: latest, list: list)
        let store = try await authenticatedStore(transport)
        defer {
            store.stop()
            Task { try? await repository.close() }
        }
        store.storage = .ready(repository)
        store.selectedID = "chat"
        await store.conversationUpdates.loadConversations()
        let baselineListReads = await transport.listReads
        XCTAssertEqual(baselineListReads, 1)

        let streamingTypes = [
            "message.delta",
            "thinking.segment",
            "reply_process.upserted",
            "reply_process.updated",
            "tool_call.upserted",
            "tool_call.completed",
        ]
        for index in 1...20 {
            let type = streamingTypes[(index - 1) % streamingTypes.count]
            let raw = Data(#"{"op":"event","event_id":\#(index),"event_type":"\#(type)","data":{"conversation_id":"chat","message_id":"m1"}}"#.utf8)
            await store.consume(try JSONDecoder().decode(UserEvent.self, from: raw))
        }
        let immediateWrites = await repository.cursorWriteCount
        XCTAssertEqual(immediateWrites, 0)

        for _ in 0..<80 {
            if (try await repository.connectionSeed().maxEventID) == 20 { break }
            try await Task.sleep(for: .milliseconds(25))
        }
        let afterStreamingListReads = await transport.listReads
        let coalescedWrites = await repository.cursorWriteCount
        let cursorAfterDeltas = try await repository.connectionSeed().maxEventID
        XCTAssertEqual(afterStreamingListReads, 1)
        XCTAssertEqual(coalescedWrites, 1)
        XCTAssertEqual(cursorAfterDeltas, 20)

        let completed = Data(#"{"op":"event","event_id":21,"event_type":"message.completed","data":{"conversation_id":"chat","message_id":"m1","content":"done"}}"#.utf8)
        await store.consume(try JSONDecoder().decode(UserEvent.self, from: completed))
        for _ in 0..<80 {
            if await transport.listReads >= 2 { break }
            try await Task.sleep(for: .milliseconds(25))
        }
        let finalListReads = await transport.listReads
        let finalCursor = try await repository.connectionSeed().maxEventID
        XCTAssertEqual(finalListReads, 2)
        XCTAssertEqual(finalCursor, 21)
    }

    func testDissolvedPollingPolicyAndDraftObservationIsolation() throws {
        func decodeChat(isMember: Bool, dissolved: Bool) throws -> Conversation {
            let raw = """
            {"id":"chat","title":"History","participants":[],"direct_kind":null,"last_message_preview":null,"last_message_at":null,"participant_ids":[],"type":"group","owner_id":"user","creator_id":"user","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"now","visibility":"public","is_member":\(isMember),"can_write":false,"dissolved_at":\(dissolved ? "\"now\"" : "null")}
            """
            return try JSONDecoder().decode(Conversation.self, from: Data(raw.utf8))
        }

        let activeMember = ConversationView.visitorPollingActions(for: try decodeChat(isMember: true, dissolved: false))
        XCTAssertEqual(activeMember.inspectAccess, false)
        XCTAssertEqual(activeMember.reloadTimeline, false)

        let dissolvedMember = ConversationView.visitorPollingActions(for: try decodeChat(isMember: true, dissolved: true))
        XCTAssertEqual(dissolvedMember.inspectAccess, false)
        XCTAssertEqual(dissolvedMember.reloadTimeline, false)

        let activeVisitor = ConversationView.visitorPollingActions(for: try decodeChat(isMember: false, dissolved: false))
        XCTAssertEqual(activeVisitor.inspectAccess, true)
        XCTAssertEqual(activeVisitor.reloadTimeline, true)

        let dissolvedVisitor = ConversationView.visitorPollingActions(for: try decodeChat(isMember: false, dissolved: true))
        XCTAssertEqual(dissolvedVisitor.inspectAccess, true)
        XCTAssertEqual(dissolvedVisitor.reloadTimeline, false)

        let mentionActor = ActorRef(type: "agent", id: "agent-1", display_name: "Helper")
        let firstCommand = ComposerExternalCommand(kind: .appendMention(mentionActor))
        var pendingCommand: ComposerExternalCommand? = firstCommand
        var lastAppliedCommandID: UUID?

        let consumedFirst = ComposerExternalCommand.consume(&pendingCommand, lastAppliedID: &lastAppliedCommandID)
        XCTAssertEqual(consumedFirst, firstCommand)
        XCTAssertNil(pendingCommand)
        XCTAssertEqual(lastAppliedCommandID, firstCommand.id)

        // Remount / onAppear with nil or stale identical command ID must never replay @mention or focus.
        XCTAssertNil(ComposerExternalCommand.consume(&pendingCommand, lastAppliedID: &lastAppliedCommandID))
        var staleReplay: ComposerExternalCommand? = firstCommand
        XCTAssertNil(ComposerExternalCommand.consume(&staleReplay, lastAppliedID: &lastAppliedCommandID))
        XCTAssertNil(staleReplay)

        // A fresh explicit command executes once and immediately clears pending state.
        let secondCommand = ComposerExternalCommand(kind: .focusEnd)
        pendingCommand = secondCommand
        XCTAssertEqual(ComposerExternalCommand.consume(&pendingCommand, lastAppliedID: &lastAppliedCommandID), secondCommand)
        XCTAssertNil(pendingCommand)
    }
}
