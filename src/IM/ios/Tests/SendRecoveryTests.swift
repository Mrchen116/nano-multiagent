import XCTest
@testable import NanoIM

@MainActor
final class SendRecoveryTests: XCTestCase {
    private let origin = URL(string: "https://im.example.test")!
    private let user = AuthUser(id: "user", username: "user", display_name: "User", owner_id: "user", locale: "en", membership_status: "active", is_company_admin: false, owned_node_ids: [], created_at: "now")
    private var directory: URL!
    private var disk: SendAttemptStore { SendAttemptStore(directory: directory) }

    override func setUpWithError() throws { directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString) }
    override func tearDownWithError() throws {
        if FileManager.default.fileExists(atPath: directory.path) { try FileManager.default.removeItem(at: directory) }
    }

    func testNewSessionAndStoreReadFrozenMentionAndAttachmentsBeforeExplicitRetry() async throws {
        let (first, transport, vault) = try await makeStore()
        await first.conversationUpdates.loadConversations()
        first.inbox.editFirstConversation { $0.participants = [ActorRef(type: "agent", id: "agent", display_name: "Before", user_id: "agent-user")] }
        first.composer.drafts["chat"] = "@Before original"
        first.uploads.attachments["chat"] = [ChatAttachment(url: "/im/v1/uploads/kept", content_type: "image/png", file_name: "kept.png")]
        await first.send("chat")
        let key = try XCTUnwrap(first.outbox.pending["chat"]?.key)
        let original = try XCTUnwrap(first.outbox.pending["chat"]?.requestBody)
        first.stop(); first.resetProjection()

        // A fresh transport owner restores credentials and reads disk, as after process termination.
        let session = Session(baseURL: origin, transport: transport, credentials: vault, sendAttempts: disk)
        _ = try await session.restore()
        let restored = ChatStore(client: IMClient(baseURL: origin, session: session), user: user)
        await restored.restoreAttempts()
        XCTAssertEqual(restored.outbox.pending["chat"]?.key, key)
        XCTAssertEqual(restored.outbox.pending["chat"]?.attachments.first?.file_name, "kept.png")
        await restored.conversationUpdates.loadConversations()
        restored.inbox.editFirstConversation { $0.participants = [ActorRef(type: "agent", id: "agent", display_name: "After", user_id: "different-user")] }
        restored.composer.drafts["chat"] = "new work"
        let newAttachment = ChatAttachment(url: "/im/v1/uploads/new", content_type: "image/png", file_name: "new.png")
        restored.uploads.attachments["chat", default: []].append(newAttachment)
        await restored.recoverPending()
        let beforeRetry = await transport.sent()
        XCTAssertEqual(beforeRetry.count, 1)
        XCTAssertNotNil(restored.outbox.pending["chat"])
        await restored.send("chat", retry: true)
        let sent = await transport.sent()
        XCTAssertEqual(sent.map(\.httpBody), [original, original])
        XCTAssertEqual(sent.map { $0.value(forHTTPHeaderField: "Idempotency-Key") }, [key, key])
        let payload = try JSONDecoder().decode(JSONValue.self, from: original)
        XCTAssertEqual(payload["content"].stringValue, "<mention type=\"user\" target_id=\"agent-user\"/> original")
        XCTAssertNil(restored.outbox.pending["chat"])
        XCTAssertEqual(restored.composer.drafts["chat"], "new work")
        XCTAssertEqual(restored.uploads.attachments["chat"]?.map(\.id), [newAttachment.id])
        XCTAssertTrue(try handoffAttempts().isEmpty)
        XCTAssertEqual(restored.history.timelines["chat"]?.map(\.id), ["sent"])
        restored.resetProjection()
    }

    func testRestoredCommittedCardUsesNamespacedLookupAndDoesNotResend() async throws {
        let (first, transport, vault) = try await makeStore()
        let input = InteractionReplyInput(source_message_id: "card", action_id: "continue", event: nil, state: ["minutes": .number(30)])
        do { _ = try await first.submitInteraction("chat", input: input, key: "card-key"); XCTFail("Expected lost acknowledgement") } catch {}
        XCTAssertNil(first.outbox.pending["chat"])
        XCTAssertEqual(first.interactionAttempt("chat", sourceMessageID: "card")?.key, "card-key")
        first.resetProjection()
        await transport.setLookup(status: 200)
        let session = Session(baseURL: origin, transport: transport, credentials: vault, sendAttempts: disk)
        _ = try await session.restore()
        let restored = ChatStore(client: IMClient(baseURL: origin, session: session), user: user)
        restored.composer.drafts["chat"] = "keep this unrelated text"
        await restored.recoverPending()
        let sent = await transport.sent(), lookups = await transport.lookupKeys()
        XCTAssertEqual(sent.count, 1)
        XCTAssertEqual(lookups, ["interaction:user:card-key"])
        XCTAssertNil(restored.interactionAttempt("chat", sourceMessageID: "card"))
        XCTAssertEqual(restored.composer.drafts["chat"], "keep this unrelated text")
        XCTAssertEqual(restored.history.timelines["chat"]?.map(\.id), ["sent"])
        XCTAssertTrue(try handoffAttempts().isEmpty)
        restored.resetProjection()
    }

    func testUnknownCardRetryKeepsOriginalBytesAndRawPostKey() async throws {
        let (first, transport, _) = try await makeStore()
        let input = InteractionReplyInput(source_message_id: "card", action_id: nil, event: .object(["type": .string("continue_conversation"), "message": .string("continue")]), state: ["choice": .string("A")])
        do { _ = try await first.submitInteraction("chat", input: input, key: "raw"); XCTFail("Expected lost acknowledgement") } catch {}
        let restored = ChatStore(client: first.client, user: user)
        await restored.recoverPending()
        let before = await transport.sent()
        XCTAssertEqual(before.count, 1)
        _ = try await restored.retryInteraction("chat", sourceMessageID: "card")
        let sent = await transport.sent(), lookups = await transport.lookupKeys()
        XCTAssertEqual(sent.map(\.httpBody), [before[0].httpBody, before[0].httpBody])
        XCTAssertEqual(sent.map { $0.value(forHTTPHeaderField: "Idempotency-Key") }, ["raw", "raw"])
        XCTAssertEqual(lookups, ["interaction:user:raw", "interaction:user:raw"])
        XCTAssertNil(restored.outbox.interactionPending["card"])
        first.resetProjection(); restored.resetProjection()
    }

    func testWriteFailureDoesNotPostAndConflictChecksAuthoritativeReceipt() async throws {
        // An unusable storage destination must fail before the first network write.
        try Data("occupied".utf8).write(to: directory)
        let (blocked, blockedTransport, _) = try await makeStore()
        blocked.composer.drafts["chat"] = "do not lose"
        await blocked.send("chat")
        let blockedRequests = await blockedTransport.sent()
        XCTAssertTrue(blockedRequests.isEmpty)
        XCTAssertEqual(blocked.outbox.optimisticMessages.first?.state, .failedRetryable)
        XCTAssertEqual(blocked.outbox.optimisticMessages.first?.draft.content, "do not lose")
        XCTAssertEqual(blocked.composer.drafts["chat"], "")
        blocked.resetProjection()
        try FileManager.default.removeItem(at: directory)

        let (store, transport, _) = try await makeStore(firstPostStatus: 409)
        await transport.setLookup(status: 200)
        store.composer.drafts["chat"] = "already accepted"
        await store.send("chat")
        let sent = await transport.sent(), lookups = await transport.lookupKeys()
        XCTAssertEqual(sent.count, 1)
        XCTAssertEqual(lookups.count, 1)
        XCTAssertNil(store.outbox.pending["chat"])
        XCTAssertEqual(store.history.timelines["chat"]?.map(\.id), ["sent"])
        store.resetProjection()
    }

    func testSignOutAndPermissionRevocationRemoveDiskAndRejectLateResult() async throws {
        let (store, transport, _) = try await makeStore(firstPostStatus: 200, gated: true)
        store.composer.drafts["chat"] = "private"
        let send = Task { await store.send("chat") }
        await transport.waitForPost()
        XCTAssertEqual(try handoffAttempts().count, 1)
        _ = await store.client.session.signOut()
        // This unit owns no AppModel observer. Apply its actual controller cleanup primitive
        // explicitly; Session only publishes lifecycle and never deletes the legacy source.
        try purgeHandoffs()
        store.resetProjection()
        await transport.releasePost()
        await send.value
        XCTAssertTrue(store.history.timelines.isEmpty)
        XCTAssertTrue(store.outbox.pending.isEmpty)
        XCTAssertTrue(try handoffAttempts().isEmpty)

        let (revoked, _, _) = try await makeStore()
        revoked.composer.drafts["chat"] = "remove with permission"
        await revoked.send("chat")
        XCTAssertEqual(try handoffAttempts().count, 1)
        await revoked.conversationUpdates.inspectConversation("chat")
        XCTAssertNil(revoked.outbox.pending["chat"])
        XCTAssertTrue(try handoffAttempts().isEmpty)
        revoked.resetProjection()
    }

    func testOriginAndAccountIsolationAndAccountIneligibilityCleanup() async throws {
        let (store, transport, _) = try await makeStore()
        store.composer.drafts["chat"] = "owner only"
        await store.send("chat")
        XCTAssertEqual(try handoffAttempts().count, 1)
        XCTAssertTrue(try handoffAttempts(origin: URL(string: "https://other.example.test")!).isEmpty)
        XCTAssertTrue(try handoffAttempts(userID: "other").isEmpty)
        var disabled = user; disabled.membership_status = "suspended"
        await transport.setCurrentUser(try wireFixture(disabled))
        _ = try await store.client.session.updateUser()
        try purgeHandoffs()
        XCTAssertTrue(try handoffAttempts().isEmpty)
        store.resetProjection()
    }

    func testBackgroundStopKeepsUnknownAttemptAndLateConfirmationKeepsNewDraft() async throws {
        for status in [0, 200] {
            let (store, transport, _) = try await makeStore(firstPostStatus: status, gated: true)
            store.composer.drafts["chat"] = "original"
            let send = Task { await store.send("chat") }
            await transport.waitForPost()
            store.composer.drafts["chat"] = "new draft"
            store.stop()
            await transport.releasePost()
            await send.value
            XCTAssertEqual(store.composer.drafts["chat"], "new draft")
            XCTAssertEqual(store.outbox.pending["chat"] != nil, status == 0)
            XCTAssertEqual(try handoffAttempts().count, status == 0 ? 1 : 0)
            store.resetProjection()
            let reopened = ChatStore(client: store.client, user: user)
            await reopened.restoreAttempts()
            XCTAssertEqual(reopened.outbox.pending["chat"] != nil, status == 0)
            reopened.resetProjection()
            try purgeHandoffs()
        }
    }

    func testReauthenticationCannotResendAnOldStoresPendingRequest() async throws {
        let (store, transport, _) = try await makeStore()
        store.composer.drafts["chat"] = "old identity generation"
        await store.send("chat")
        XCTAssertNotNil(store.outbox.pending["chat"])
        _ = try await store.client.session.login(username: "user", password: "test")
        await store.send("chat", retry: true)
        let sent = await transport.sent()
        XCTAssertEqual(sent.count, 1, "the old Session revision must not authorize another POST")
        XCTAssertEqual(try handoffAttempts().count, 1, "same-account reauthentication alone is not an explicit discard")
        let next = ChatStore(client: store.client, user: user)
        await next.restoreAttempts()
        XCTAssertEqual(next.outbox.pending["chat"]?.key, store.outbox.pending["chat"]?.key)
        let afterRestore = await transport.sent()
        XCTAssertEqual(afterRestore.count, 1, "the new owner may restore, but never automatically resend")
        store.resetProjection(); next.resetProjection()
    }

    func testQuotedSendFreezesIdentityAndCardSubmissionLeavesQuoteDraftIntact() async throws {
        let (store, _, _) = try await makeStore()
        let repository = try await openRepository(for: store)
        await store.conversationUpdates.loadConversations()
        let reply = ChatReply(message_id: "original", sender: ActorRef(type: "user", id: "peer"),
                              content: "Original text", attachments: [])
        store.setReply("chat", reply)
        await store.flushDrafts()
        let seed = try await repository.bootstrapSeed()
        XCTAssertEqual(seed.replies["chat"], reply)
        let input = InteractionReplyInput(source_message_id: "card", state: [:])
        let card = try store.client.prepareMessage(PendingSend(content: "", attachments: [], reply: reply),
                                                   userID: user.id, interaction: input)
        let cardBody = try JSONDecoder().decode(JSONValue.self, from: XCTUnwrap(card.requestBody))
        XCTAssertNil(cardBody.objectValue?["reply_to_message_id"])
        XCTAssertNotNil(cardBody.objectValue?["interaction_reply"])
        try await repository.upsertPending(SendAttempt(conversationID: "chat", sourceMessageID: "card", draft: card),
                                           write: repository.writeContext())
        let afterCard = try await repository.bootstrapSeed()
        XCTAssertEqual(afterCard.replies["chat"], reply)

        store.setDraft("chat", "My reply")
        await store.send("chat")
        let frozen = try XCTUnwrap(store.outbox.pending["chat"])
        let payload = try JSONDecoder().decode(JSONValue.self, from: XCTUnwrap(frozen.requestBody))
        XCTAssertEqual(payload["reply_to_message_id"].stringValue, "original")
        let pending = try await repository.pendingAttempts()
        let restored = try XCTUnwrap(pending.first { $0.sourceMessageID == nil }?.draft)
        XCTAssertEqual(restored.reply, reply)
        XCTAssertEqual(restored.key, frozen.key)
        XCTAssertEqual(restored.requestBody, frozen.requestBody)
        let consumed = try await repository.bootstrapSeed()
        XCTAssertNil(consumed.replies["chat"])
        store.resetProjection()
        try await repository.close()
    }

    func testNewBodiesOmitPrivateBackgroundButLegacyFrozenBodyIsUnchanged() async throws {
        let (store, transport, _) = try await makeStore()
        let draft = try store.client.prepareMessage(PendingSend(content: "handwritten", attachments: []), userID: user.id)
        let body = try JSONDecoder().decode(JSONValue.self, from: XCTUnwrap(draft.requestBody))
        XCTAssertNil(body.objectValue?["interaction_contexts"])
        // Bytes from a previous app version must survive preparation, persistence and resend.
        let bytes = Data(#"{ "content":"old", "interaction_contexts":[{"source_message_id":"card","state":{}}] }"#.utf8)
        var legacy = PendingSend(content: "old", attachments: []); legacy.requestBody = bytes
        let frozen = try store.client.prepareMessage(legacy, userID: user.id)
        XCTAssertEqual(frozen.requestBody, bytes)
        try disk.save(SendAttempt(conversationID: "chat", sourceMessageID: nil, draft: frozen), origin: origin, userID: user.id)
        let restored = ChatStore(client: store.client, user: user)
        await restored.restoreAttempts()
        await restored.send("chat", retry: true)
        let sent = await transport.sent()
        XCTAssertEqual(sent.first?.httpBody, bytes)
        store.resetProjection(); restored.resetProjection()
    }

    func testOversizedBackgroundKeepsTheDurableDraftAndAttachmentsForANewSend() async throws {
        let (store, transport, _) = try await makeStore(firstPostStatus: 422)
        let repository = try await openRepository(for: store)
        await store.conversationUpdates.loadConversations()
        store.setDraft("chat", "keep my message")
        let attachment = ChatAttachment(url: "/im/v1/uploads/kept", content_type: "image/png", file_name: "kept.png")
        store.uploads.attachments["chat"] = [attachment]
        await store.send("chat")
        let rejected = await transport.sent()
        XCTAssertEqual(rejected.count, 1)
        XCTAssertTrue(store.errors["chat"]?.contains(L("消息尚未发送", "not sent")) == true)
        // Oversized background stays as a retryable failed bubble preserving message, attachments, and card edits.
        XCTAssertEqual(store.outbox.optimisticMessages.first?.state, .failedRetryable)
        XCTAssertEqual(store.outbox.optimisticMessages.first?.draft.content, "keep my message")
        XCTAssertEqual(store.outbox.optimisticMessages.first?.draft.attachments.map(\.id), [attachment.id])
        XCTAssertEqual(store.outbox.optimisticMessages.first?.needsCardFlush, true)
        XCTAssertEqual(store.composer.drafts["chat"], "")
        let lookups = await transport.lookupKeys()
        XCTAssertTrue(lookups.isEmpty)
        // Retrying the failed bubble reuses the same key and succeeds once card content is reduced.
        await store.send("chat", retry: true)
        let sent = await transport.sent()
        XCTAssertEqual(sent.count, 2)
        XCTAssertEqual(sent.first?.value(forHTTPHeaderField: "Idempotency-Key"), sent.last?.value(forHTTPHeaderField: "Idempotency-Key"))
        XCTAssertNil(store.outbox.pending["chat"])
        XCTAssertTrue(store.outbox.optimisticMessages.isEmpty)
        store.resetProjection()
        try await repository.close()
    }

    func testOversizedBackgroundOnRetryRestoresTheOriginalDraftAfterColdRestore() async throws {
        let (first, transport, _) = try await makeStore()
        let repository = try await openRepository(for: first)
        await first.conversationUpdates.loadConversations()
        first.setDraft("chat", "persisted before disconnect")
        await first.send("chat")
        let frozen = try XCTUnwrap(first.outbox.pending["chat"])
        first.resetProjection()

        let reopened = ChatStore(client: first.client, user: user)
        let seed = try await repository.bootstrapSeed()
        reopened.bind(storage: .ready(repository), seed: seed)
        await reopened.reloadPending()
        XCTAssertEqual(reopened.outbox.pending["chat"]?.key, frozen.key)
        await transport.setNextPostStatus(422)
        await reopened.send("chat", retry: true)
        let requests = await transport.sent()
        XCTAssertEqual(requests.map(\.httpBody), [frozen.requestBody, frozen.requestBody])
        XCTAssertEqual(reopened.outbox.optimisticMessages.first?.state, .failedRetryable)
        XCTAssertEqual(reopened.outbox.optimisticMessages.first?.draft.content, frozen.content)
        XCTAssertEqual(reopened.outbox.optimisticMessages.first?.needsCardFlush, true)
        reopened.resetProjection()
        try await repository.close()
    }

    private func openRepository(for store: ChatStore) async throws -> ChatRepository {
        await store.restoreAttempts()
        let storage = persistence()
        let repository = try ChatRepository.open(storage.partition, location: storage.location, legacyAttemptRoot: directory)
        await store.client.session.useChatStorage(storage.partition, location: storage.location)
        let seed = try await repository.bootstrapSeed()
        store.bind(storage: .ready(repository), seed: seed)
        return repository
    }

    private func persistence(origin: URL? = nil, userID: String? = nil) -> ChatAttemptPersistence {
        let partition = ChatPartition(origin: origin ?? self.origin, userID: userID ?? user.id)
        let location = ChatStorageLocation.directory(directory.appendingPathComponent("Chat", isDirectory: true)
            .appendingPathComponent(partition.digest, isDirectory: true))
        return ChatAttemptPersistence.shared(partition: partition, location: location)
    }
    private func handoffAttempts(origin: URL? = nil, userID: String? = nil) throws -> [SendAttempt] {
        try persistence(origin: origin, userID: userID).loadHandoffs().map(\.attempt)
    }
    private func purgeHandoffs() throws {
        let persistence = persistence()
        try ChatRepository.purgeFiles(partition: persistence.partition, location: persistence.location)
    }

    private func makeStore(firstPostStatus: Int = 0, gated: Bool = false) async throws -> (ChatStore, RecoveryTransport, LockedMemoryCredentials) {
        let pair = try TokenPair(access_token: "token", refresh_token: "refresh", user: user).responseFixture()
        let transport = RecoveryTransport(pair: pair, user: try wireFixture(user), firstPostStatus: firstPostStatus, gated: gated)
        let vault = LockedMemoryCredentials()
        let session = Session(baseURL: origin, transport: transport, credentials: vault, sendAttempts: disk)
        _ = try await session.login(username: "user", password: "test")
        return (ChatStore(client: IMClient(baseURL: origin, session: session), user: user), transport, vault)
    }
}

private actor RecoveryTransport: HTTPTransport {
    let pair: Data
    var user: Data
    let firstPostStatus: Int
    let gated: Bool
    var posts: [URLRequest] = []
    var lookups: [String] = []
    var lookupStatus = 404
    var nextPostStatus: Int?
    var postStarted = false
    var start: CheckedContinuation<Void, Never>?
    var release: CheckedContinuation<Void, Never>?
    let message = Data(#"{"id":"sent","conversation_id":"chat","sender":{"type":"user","id":"user"},"sender_user_id":"user","sender_type":"user","content":"confirmed","attachments":[],"permission_requests":[],"delivery_status":"pending","created_at":"now"}"#.utf8)
    let list = Data(#"{"items":[{"id":"chat","title":"Chat","participants":[],"direct_kind":null,"last_message_preview":null,"last_message_at":null,"participant_ids":["user"],"type":"direct","owner_id":"user","creator_id":"user","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"now"}]}"#.utf8)
    init(pair: Data, user: Data, firstPostStatus: Int, gated: Bool) { self.pair = pair; self.user = user; self.firstPostStatus = firstPostStatus; self.gated = gated }
    func sent() -> [URLRequest] { posts }
    func lookupKeys() -> [String] { lookups }
    func setLookup(status: Int) { lookupStatus = status }
    func setNextPostStatus(_ status: Int) { nextPostStatus = status }
    func setCurrentUser(_ data: Data) { user = data }
    func waitForPost() async { if !postStarted { await withCheckedContinuation { start = $0 } } }
    func releasePost() { release?.resume(); release = nil }
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let path = request.url!.path
        var status = 200
        let data: Data
        if path == "/im/v1/auth/me" { data = user }
        else if path.contains("/auth/") { data = pair }
        else if path.contains("/message-attempts/") {
            lookups.append(request.url!.lastPathComponent)
            status = lookupStatus; data = status == 200 ? message : Data(#"{"detail":"not found"}"#.utf8)
        } else if path.hasSuffix("/messages"), request.httpMethod == "POST" {
            posts.append(request)
            if gated { await withCheckedContinuation { release = $0; postStarted = true; start?.resume(); start = nil } }
            if posts.count == 1, firstPostStatus == 0 { throw URLError(.networkConnectionLost) }
            status = nextPostStatus ?? (posts.count == 1 ? firstPostStatus : 200)
            nextPostStatus = nil
            data = status == 200 ? message : status == 422
                ? Data(#"{"detail":{"code":"interaction_background_too_large","message":"raw-server-detail"}}"#.utf8)
                : Data(#"{"detail":{"code":"message_attempt_conflict","message":"conflict"}}"#.utf8)
        } else if path.hasSuffix("/messages") { data = Data(#"{"items":[],"next_before_message_id":null}"#.utf8) }
        else if path == "/im/v1/conversations" { data = list }
        else { status = 404; data = Data(#"{"detail":"not found"}"#.utf8) }
        return (data, HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: [:])!)
    }
}
