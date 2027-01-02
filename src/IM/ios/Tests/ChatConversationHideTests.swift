import XCTest
@testable import NanoIM

final class ChatConversationHideTests: XCTestCase {
    private var root: URL!
    private let origin = URL(string: "https://im.example.test")!
    private var partition: ChatPartition { ChatPartition(origin: origin, userID: "user") }

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        if let root, FileManager.default.fileExists(atPath: root.path) {
            try FileManager.default.removeItem(at: root)
        }
    }

    private func openRepo() throws -> ChatRepository {
        let location = ChatStorageLocation.directory(root.appendingPathComponent("db", isDirectory: true))
        return try ChatRepository.open(partition, location: location, legacyAttemptRoot: root.appendingPathComponent("legacy", isDirectory: true))
    }

    private func sampleConversation(_ id: String, isHidden: Bool? = false, role: String? = nil, isObserver: Bool? = false, type: String = "direct") throws -> Conversation {
        let roleField = role.map { #","role":"\#($0)""# } ?? ""
        let hiddenField = isHidden.map { #","is_hidden":\#($0)"# } ?? ""
        let observerField = isObserver.map { #","is_observer":\#($0)"# } ?? ""
        let json = """
        {"id":"\(id)","title":"Chat \(id)","type":"\(type)","direct_kind":"user-agent","owner_id":"o1","creator_id":"user","is_pinned":true,"is_muted":false,"unread_count":2,"created_at":"2026-04-01T00:00:00Z","participant_ids":["user","a1"],"participants":[{"type":"user","id":"user","user_id":"user","display_name":"Me"},{"type":"agent","id":"a1","user_id":"ua1","display_name":"Agent"\(roleField)}],"is_member":true,"can_write":true\(observerField)\(hiddenField)}
        """
        return try JSONDecoder().decode(Conversation.self, from: Data(json.utf8))
    }

    private func sampleMessage(_ id: String, conversationID: String, threadRoot: String? = nil) throws -> ChatMessage {
        let rootField = threadRoot.map { #","thread_root_message_id":"\#($0)""# } ?? ""
        let json = """
        {"id":"\(id)","conversation_id":"\(conversationID)","sender_user_id":"user","sender_type":"user","delivery_status":"completed","permission_requests":[],"sender":{"type":"user","id":"user","display_name":"Me"},"content":"hello \(id)","attachments":[],"created_at":"2026-04-01T00:01:00Z"\(rootField)}
        """
        return try JSONDecoder().decode(ChatMessage.self, from: Data(json.utf8))
    }

    func testRepositoryHideRemovesConversationWithoutTombstoneAndGuardsAllFKChildWrites() async throws {
        let repo = try openRepo()
        let conv = try sampleConversation("c-hide")
        let ctx1 = try await repo.writeContext()
        _ = try await repo.applySnapshot([conv], maxEventID: 1, snapshotSeq: 1, write: ctx1)
        try await repo.setDraft("c-hide", body: "unsent draft")
        let draftBefore = try await repo.draft("c-hide")
        XCTAssertEqual(draftBefore, "unsent draft")

        // Hide removes conversation & draft WITHOUT writing a revocation tombstone.
        let ctx2 = try await repo.writeContext()
        try await repo.hideConversation("c-hide", write: ctx2)
        let convsAfterHide = try await repo.conversations()
        let draftAfterHide = try await repo.draft("c-hide")
        let revokedAfterHide = try await repo.revokedConversations()
        XCTAssertTrue(convsAfterHide.isEmpty)
        XCTAssertNil(draftAfterHide)
        XCTAssertFalse(revokedAfterHide.contains("c-hide"))

        // All 5 FK child-table writers must succeed cleanly without FK errors when `conversations` row is absent.
        let ctx3 = try await repo.writeContext()
        let msg = try sampleMessage("m-1", conversationID: "c-hide")
        let page = try await repo.applyPage("c-hide", items: [TimelineItem(type: "message", message: msg)], hasEarlierMessages: false, executionCleanupRevision: 0, write: ctx3)
        XCTAssertEqual(page.items.count, 1)
        try await repo.setDraft("c-hide", body: "memory only draft")
        let draftMissingParent = try await repo.draft("c-hide")
        XCTAssertNil(draftMissingParent)
        try await repo.markReadBoundary("c-hide", messageID: "m-1")
        let reply = try sampleMessage("m-reply", conversationID: "c-hide", threadRoot: "m-1")
        try await repo.saveThreadWindow("c-hide", rootID: "m-1", root: msg, replies: [reply], replyCount: 1, cleanupRevision: 0, write: ctx3)

        // Pending send without parent conversation row + removePending(restoreDraft: true) must NOT throw FK error.
        let attempt = SendAttempt(
            conversationID: "c-hide",
            sourceMessageID: nil,
            draft: PendingSend(key: "k-1", content: "reopen msg", attachments: [], requestBody: Data(#"{"content":"reopen msg"}"#.utf8))
        )
        try await repo.upsertPending(attempt, write: ctx3)
        try await repo.removePending(attempt, restoreDraft: true, write: ctx3)
        let pendingAfter = try await repo.pendingCount()
        XCTAssertEqual(pendingAfter, 0)

        // clearRevocationTombstone clears stale offline tombstones without inserting into `conversations`.
        try await repo.revoke("c-hide", reason: .snapshotAbsent, write: ctx3)
        let revokedBeforeClear = try await repo.revokedConversations()
        XCTAssertTrue(revokedBeforeClear.contains("c-hide"))
        let ctx4 = try await repo.writeContext()
        try await repo.clearRevocationTombstone("c-hide", write: ctx4)
        let revokedAfterClear = try await repo.revokedConversations()
        let convsAfterClear = try await repo.conversations()
        XCTAssertFalse(revokedAfterClear.contains("c-hide"))
        XCTAssertTrue(convsAfterClear.isEmpty)

        try await repo.close()
    }

    @MainActor
    func testChatInfoViewCanRemoveFromListGuardsActivePAAndAntiFlash() throws {
        let paChat = try sampleConversation("c-pa", isHidden: false, role: "personal")
        let regularDM = try sampleConversation("c-dm", isHidden: false, role: nil)
        let observerDM = try sampleConversation("c-obs", isHidden: false, role: "personal", isObserver: true)
        let hiddenDM = try sampleConversation("c-hid", isHidden: true, role: nil)
        let groupChat = try sampleConversation("c-grp", isHidden: false, type: "group")

        // Active PA blocked both synchronously via knownPersonalConversationID and while loading (anti-flash).
        XCTAssertFalse(ChatInfoView.canRemoveFromList(chat: paChat, personalBindingConversationID: nil, knownPersonalConversationID: "c-pa", personalLoaded: false))
        XCTAssertFalse(ChatInfoView.canRemoveFromList(chat: paChat, personalBindingConversationID: nil, knownPersonalConversationID: nil, personalLoaded: false))
        XCTAssertFalse(ChatInfoView.canRemoveFromList(chat: paChat, personalBindingConversationID: "c-pa", knownPersonalConversationID: nil, personalLoaded: true))

        // Old/inactive/deleted PA chat (loaded binding points elsewhere or is nil) is allowed even if pre-load heuristic passed its ID.
        XCTAssertTrue(ChatInfoView.canRemoveFromList(chat: paChat, personalBindingConversationID: "c-other-pa", knownPersonalConversationID: "c-other-pa", personalLoaded: true))
        XCTAssertTrue(ChatInfoView.canRemoveFromList(chat: paChat, personalBindingConversationID: nil, knownPersonalConversationID: paChat.id, personalLoaded: true))
        XCTAssertTrue(ChatInfoView.canRemoveFromList(chat: paChat, personalBindingConversationID: "c-new-pa", knownPersonalConversationID: paChat.id, personalLoaded: true))
        // Regular DM and observer DM are allowed; hidden DM and group are excluded.
        XCTAssertTrue(ChatInfoView.canRemoveFromList(chat: regularDM, personalBindingConversationID: "c-pa", knownPersonalConversationID: "c-pa", personalLoaded: true))
        XCTAssertTrue(ChatInfoView.canRemoveFromList(chat: observerDM, personalBindingConversationID: "c-pa", knownPersonalConversationID: "c-pa", personalLoaded: false))
        XCTAssertFalse(ChatInfoView.canRemoveFromList(chat: hiddenDM, personalBindingConversationID: "c-pa", knownPersonalConversationID: "c-pa", personalLoaded: true))
        XCTAssertFalse(ChatInfoView.canRemoveFromList(chat: groupChat, personalBindingConversationID: "c-pa", knownPersonalConversationID: "c-pa", personalLoaded: true))

        // Verify EmptyResponse native HTTP projection accepts .chatHideConversation for both request and 204 reply.
        XCTAssertTrue(EmptyResponse.imRequests.contains(.chatHideConversation))
        XCTAssertTrue(EmptyResponse.imReplies.contains(.chatHideConversation))
    }
}

extension ChatLocalFirstTests {
    func testConversationHiddenAndUnhiddenEventsAndMemoryOnlyHiddenReopen() async throws {
        let (store, stub) = try await seededStore(conversations: ["a", "b"], messages: 1)
        store.selectedID = "a"
        store.setDraft("a", "draft to clear")
        store.composer.setThreadDraft(conversationID: "a", rootMessageID: "r1", text: "thread draft")

        // Validate wire contracts accept conversation.hidden and conversation.unhidden.
        let hiddenFrame = #"{"op":"event","event_type":"conversation.hidden","conversation_id":"a","data":{"conversation_id":"a"}}"#
        let unhiddenFrame = #"{"op":"event","event_type":"conversation.unhidden","conversation_id":"a","data":{"conversation_id":"a"}}"#
        _ = try IMNativeValidator.shared.userFrame(hiddenFrame, outgoing: false)
        _ = try IMNativeValidator.shared.userFrame(unhiddenFrame, outgoing: false)

        await store.consume(try JSONDecoder().decode(UserEvent.self, from: Data(hiddenFrame.utf8)))
        XCTAssertFalse(store.inbox.conversations.contains(where: { $0.id == "a" }))
        XCTAssertNil(store.selectedID)
        XCTAssertEqual(store.composer.drafts["a"] ?? "", "")
        XCTAssertEqual(store.composer.threadDraft(conversationID: "a", rootMessageID: "r1"), "")
        let repoConvs = try await store.repository?.conversations() ?? []
        XCTAssertFalse(repoConvs.contains(where: { $0.id == "a" }))

        // Reopening hidden conversation via confirmConversation keeps it memory-only (never writes to SQLite `conversations`)
        // and flushing a draft in memory-only mode never degrades local storage.
        var hiddenDetail = try conversation("a")
        hiddenDetail.is_hidden = true
        await stub.setDetail(try wireFixture(hiddenDetail))
        let confirmed = await store.conversationUpdates.confirmConversation("a")
        XCTAssertTrue(confirmed)
        XCTAssertTrue(store.inbox.isHiddenMemoryOnly("a"))
        XCTAssertTrue(store.access.canRead("a"))
        let repoConvsAfterInspect = try await store.repository?.conversations() ?? []
        XCTAssertFalse(repoConvsAfterInspect.contains(where: { $0.id == "a" }))

        store.setDraft("a", "typing in reopened hidden chat")
        await store.flushDrafts()
        XCTAssertNil(store.storageDegradedReason)
        XCTAssertEqual(store.composer.drafts["a"], "typing in reopened hidden chat")

        // conversation.unhidden clears hidden flag on inspectedConversation and schedules list refresh.
        await store.consume(try JSONDecoder().decode(UserEvent.self, from: Data(unhiddenFrame.utf8)))
        XCTAssertEqual(store.inbox.inspectedConversation?.is_hidden, false)
        XCTAssertTrue(store.journal.needsList || store.journal.refreshTask != nil)

        store.resetProjection()
        try await store.repository?.close()
    }
}
