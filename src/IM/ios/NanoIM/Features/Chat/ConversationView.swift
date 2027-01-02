import SwiftUI
import PhotosUI
import UniformTypeIdentifiers


struct ConversationView: View {
    @Bindable var store: ChatStore
    let conversationID: String
    let openChat: (String) -> Void
    let openInbox: () -> Void

    init(store: ChatStore, conversationID: String, openChat: @escaping (String) -> Void, openInbox: @escaping () -> Void) {
        self.store = store
        self.conversationID = conversationID
        self.openChat = openChat
        self.openInbox = openInbox
        let initialConv = store.inbox.inspectedConversation?.id == conversationID
            ? store.inbox.inspectedConversation
            : store.inbox.conversations.first { $0.id == conversationID }
        let hasLocation = store.messageLocation?.conversationID == conversationID
        let expectingUnread = !hasLocation && (initialConv?.unreadSegments().main ?? 0) > 0
        var anchor = ChatUnreadAnchorState()
        anchor.reset(scopeKey: conversationID, expectingUnread: expectingUnread, hasExplicitTarget: hasLocation)
        let coordinator = ChatScrollCoordinator()
        coordinator.deferAutoLatest = anchor.shouldDeferBottomAnchor
        _unreadAnchor = State(initialValue: anchor)
        _scrollState = State(initialValue: coordinator)
    }

    @Environment(\.scenePhase) private var phase
    @State private var commands: [ChatCommandSet] = []
    @State private var scrollState: ChatScrollCoordinator
    @State private var scrollAttachment: UUID?
    @State private var cardPresentations = InteractiveCardPresentations()
    @State private var confirmFork: ChatMessage?
    @State private var confirmReeditKey: String?
    @State private var operationError: String?
    @Environment(\.teamDiscoveryEnabled) private var teamDiscoveryEnabled
    @State private var card: ChatCardTarget?
    @State private var peer: Contact?
    @State private var work = ChatWorkNavigation()
    private struct WaitDestination: Hashable {
        let agentID, session, turn: String
        let canManage: Bool
    }
    @State private var waitDestination: WaitDestination?
    @State private var workContacts: [String: Contact] = [:]
    @State private var mentionDirectory = ContactDirectoryPages(allPages: true)
    @State private var history: MessageContextPage?
    @State private var historyVisit: UUID?
    @State private var targetReply: String?
    @State private var retryLocation: ChatMessageLocation?
    private var location: ChatMessageLocation? {
        store.messageLocation.flatMap { $0.conversationID == conversationID ? $0 : nil }
    }
    private var directContact: Contact? {
        guard let agentID = conversation?.directActivityAgentID else { return nil }
        return workContacts[agentID]
    }
    private var headerContact: Contact? {
        if let peer { return peer }
        guard let id = conversation?.directActivityAgentID else { return nil }
        return directContact ?? store.directory.agentContacts[id]
    }

    private var headerAction: (() -> Void)? {
        if let directContact, directContact.lifecycle_disabled != true {
            return { work.activity = directContact }
        }
        if let headerContact {
            return { card = ChatCardTarget(actor: headerContact.actor) }
        }
        if let conversation,
           conversation.type == "direct",
           conversation.is_observer != true,
           conversation.direct_kind != "agent-agent",
           let agent = conversation.peerAgent {
            return { card = ChatCardTarget(actor: agent) }
        }
        return nil
    }

    private func cardAction(_ message: ChatMessage) -> (() -> Void)? {
        if message.isSystemMessage {
            guard let actor = message.taskNoticeActor(in: conversation?.participants ?? []) else { return nil }
            return { card = ChatCardTarget(actor: actor) }
        }
        guard message.sender.avatar_id?.hasPrefix("external:") != true else { return nil }
        let actor = conversation?.participants.first(where: { $0.id == message.sender.id && $0.type == message.sender.type })
            ?? ActorRef(
                avatar_id: message.sender.avatar_id,
                type: message.sender.type,
                id: message.sender.id,
                display_name: message.sender.display_name,
                user_id: message.sender.user_id ?? message.sender_user_id,
                is_stale: message.sender.is_stale,
                is_deleted: message.sender.is_deleted,
                role: message.sender.role,
                avatar_variant: message.sender.avatar_variant,
                avatar_version: message.sender.avatar_version
            )
        return { card = ChatCardTarget(actor: actor) }
    }

    private func quickMentionAction(_ message: ChatMessage) -> (() -> Void)? {
        guard let actor = ChatIdentityPresentation.canQuickMention(
            message: message,
            in: conversation,
            selfID: store.user.id
        ) else { return nil }
        return { composerCommand = ComposerExternalCommand(kind: .appendMention(actor)) }
    }

    static func visitorPollingActions(for conversation: Conversation?) -> (inspectAccess: Bool, reloadTimeline: Bool) {
        let isNonMemberVisitor = conversation?.is_member == false
        return (
            inspectAccess: isNonMemberVisitor,
            reloadTimeline: isNonMemberVisitor && conversation?.dissolved_at == nil
        )
    }

    @State private var composerEditing = false
    @State private var composerCommand: ComposerExternalCommand?
    @State private var copied = false
    @State private var copiedLink = false
    @State private var forwardingMessage: ChatMessage?
    @State private var forwardedTarget: Conversation?
    @State private var threadRoot: ChatMessage?
    @State private var showConversationTasks = false
    @State private var loadingHistory = false
    private var supportsConversationTasks: Bool {
        guard let conversation else { return false }
        return conversation.is_observer != true && conversation.external_source == nil
    }
    @State private var isAppeared = false
    @State private var composerOccluding = false
    @State private var visibilityTracker = ChatVisibleReceiptTracker()
    @State private var lastWatermarkMessageID: String?
    @State private var visibleRootIDs: Set<String> = []
    @State private var bottomVisibleRootIDs: Set<String> = []
    @State private var unreadAnchor: ChatUnreadAnchorState
    private struct ReadWatermarkTrigger: Equatable {
        let conversationID: String
        let messageID: String?
        let canMark: Bool
        let online: Bool
        let unreadCount: Int
    }
    private struct UnreadAnchorEvalKey: Equatable {
        let conversationID: String
        let serverHydrated: Bool
        let serverFirstUnreadID: String?
        let loadedIDs: [String]
        let hasMoreOlder: Bool
        let loadingHistory: Bool
        let hasExplicitTarget: Bool
    }
    private var isOccluded: Bool {
        !isAppeared
            || threadRoot != nil
            || waitDestination != nil
            || work.activity != nil
            || work.destination != nil
            || work.failureDestination != nil
            || card != nil
            || forwardingMessage != nil
            || showConversationTasks
            || confirmFork != nil
            || confirmReeditKey != nil
            || composerOccluding
            || store.activeMediaCoverCount > 0
    }
    private var canSendReadReceipts: Bool {
        phase == .active
            && !isOccluded
            && location == nil
            && store.selectedID == conversationID
            && store.access.canRead(conversationID)
            && conversation != nil
            && conversation?.is_observer != true
            && conversation?.is_member != false
    }
    @State private var highlightedRootID: String?
    @State private var unseenCount = 0
    @State private var seenLiveMessageIDs: Set<String> = []
    @State private var lastKnownTailID: String?
    @State private var seenLiveInitialized = false
    @State private var dismissedJump: (conversationID: String, count: Int)?
    @State private var jumpStatus: ThreadJumpStatus = .idle
    private enum ThreadJumpStatus: Equatable {
        case idle
        case loading(String)
        case failed(String)
        case limitExceeded(String)
    }
    private var conversationUnreadThreads: [UnreadThreadSummary] {
        store.receipts.unreadThreads[conversationID] ?? []
    }
    private func activeJumpTarget(in items: [TimelineItem]) -> UnreadThreadJumpTarget? {
        guard location == nil && history == nil else { return nil }
        let unread = conversationUnreadThreads
        if let dismissed = dismissedJump,
           dismissed.conversationID == conversationID,
           dismissed.count == unread.count {
            return nil
        }
        return UnreadThreadJumpSelector.select(
            unreadThreadIDs: unread.map(\.root_message_id),
            loadedRootIDs: items.compactMap { $0.message?.id },
            visibleRootIDs: visibleRootIDs
        )
    }
    private var conversation: Conversation? { store.inbox.inspectedConversation?.id == conversationID ? store.inbox.inspectedConversation : store.inbox.conversations.first { $0.id == conversationID } }
    private var items: [TimelineItem] {
        // A visitor's cached window can be retained during authority verification.
        guard !store.access.checkingAccess.contains(conversationID) else { return [] }
        let source = history.flatMap { store.visibleContext($0, in: conversationID) } ?? store.history.timelines[conversationID] ?? []
        let timeline = source.filter { $0.message?.thread_root_message_id == nil }
        guard timeline.contains(where: { $0.message == nil }) else { return timeline }
        let messageIDs = Set(timeline.compactMap { $0.message?.id })
        return timeline.filter { $0.message != nil || messageIDs.contains($0.before_message_id ?? "") }
    }
    private func handlingLabel(_ items: [TimelineItem], agentID: String) -> (text: String, waiting: Bool)? {
        let agentStatus = store.directory.agentDisplayStatus(for: agentID)
        let isUnavailable = agentStatus == .disabled || agentStatus == .stopping || agentStatus == .deleted
        guard history == nil, store.connection == .online else { return nil }
        let isOffline = agentStatus == .offline || store.directory.agentContacts[agentID]?.status == "offline"
        guard let state = ChatTimelinePresentation.directAgentHandling(
            in: items,
            selfUserID: store.user.id,
            isOffline: isOffline,
            isUnavailable: isUnavailable
        ) else { return nil }
        switch state {
        case .offline:
            return (L("对方暂时离线，上线后将收到消息", "Currently offline. Your message will arrive when they reconnect."), false)
        case .waiting:
            return (L("消息已发出，等待对方接收…", "Message sent. Waiting for the recipient…"), false)
        case .thinking(let messageID):
            return (L("正在思考…", "Thinking…"), store.currentWait?.messageID == messageID)
        case .accepted:
            return (L("消息已接收，等待处理…", "Message received. Waiting for processing…"), false)
        }
    }

    @ViewBuilder private func waitLabel(_ wait: ChatAgentWait, received: Date, agentID: String) -> some View {
        if wait.kind == "retrying" {
            Text(wait.label(now: wait.server_ms)).font(.caption).foregroundStyle(NanoTheme.warmText)
        } else {
            let offset = Double((wait.server_ms - wait.since_ms) % 60_000) / 1000
            TimelineView(.periodic(from: received.addingTimeInterval(-offset), by: 60)) { context in
                let now = wait.server_ms + Int(max(0, context.date.timeIntervalSince(received)) * 1000)
                Text(wait.label(now: now)).font(.caption).foregroundStyle(.secondary)
            }
        }
        if let session = wait.session_id, let turn = wait.turn_id {
            Button {
                UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                waitDestination = WaitDestination(agentID: agentID, session: session, turn: turn,
                    canManage: headerContact?.isManaged(by: store.user) == true)
            } label: {
                Text(L("查看详情", "View details")).font(.caption.weight(.medium))
                    .foregroundStyle(NanoTheme.accent).fixedSize()
            }
        }
    }

    private func cardIdentities(in items: [TimelineItem]) -> Set<InteractiveCardIdentity> {
        Set(items.compactMap(\.message).filter { $0.interactive?.catalog_version == "nano-iui-1" }
            .map(InteractiveCardIdentity.init))
    }
    private var optimisticTail: [OptimisticMessage] {
        guard history == nil else { return [] }
        return store.optimisticTail(conversationID: conversationID, threadRootID: nil, confirmedMessages: items.compactMap(\.message))
    }
    var body: some View {
        let items = self.items
        let timestampIDs = ChatTimelinePresentation.timestampMessageIDs(in: items)
        let timelinePhase = store.timelinePhase(conversationID)
        VStack(spacing: 0) {
            ForEach((conversation?.participants ?? []).filter { $0.type == "agent" }, id: \.id) { agent in
                AgentLifecycleChatNotice(client: store.client, agent: agent)
            }
            if let error = store.errors[conversationID] ?? operationError {
                HStack {
                    ErrorNotice(message: error)
                    if let retryLocation {
                        Button(L("重试", "Retry")) { store.messageLocation = retryLocation }
                    }
                }.padding(10)
            }
            timelineScrollView(items: items, timestampIDs: timestampIDs, timelinePhase: timelinePhase)
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            Group {
                if store.access.revokedChats.contains(conversationID) {
                    Text(L("此聊天已不可访问。", "This conversation is no longer accessible.")).font(.caption).foregroundStyle(.secondary).padding().frame(maxWidth: .infinity).background(.bar)
                } else if store.access.checkingAccess.contains(conversationID) {
                    VStack {
                        if store.transport.continuity.readFailures[.access(conversationID)] != nil {
                            Text(L("无法确认聊天权限", "Could not confirm conversation access"))
                            Text(store.readFailureBody(.access(conversationID))).font(.caption).foregroundStyle(.secondary)
                            Button(L("重试", "Retry")) { Task { await store.conversationUpdates.retryAccess(conversationID) } }
                                .buttonStyle(.crewdenSecondary)
                        } else {
                            ProgressView(L("正在确认聊天权限…", "Checking conversation access…"))
                        }
                    }.padding().frame(maxWidth: .infinity).background(.bar)
                } else if let conversation, conversation.can_write == false {
                    VStack {
                        Text(conversation.is_observer == true
                             ? L("Agent 协作 · 只读", "Agent collaboration · read only")
                             : conversation.dissolved_at != nil
                               ? L("已解散群历史 · 只读", "Dissolved group history · read only")
                               : conversation.write_blocked_reason == "agent_private"
                                 ? L("该助手当前设为私有，暂不对外接收或发送消息", "This assistant is currently private and unavailable for external messages.")
                                 : conversation.write_blocked_reason == "agent_project_restricted"
                                   ? L("该助手仅面向同项目私密群成员开放，当前无法继续发送消息", "This assistant is open only to members sharing an active private project group and is currently read-only.")
                                   : L("公开群 · 加入后可参与", "Public group · join to participate")).font(.caption).foregroundStyle(.secondary)
                        if conversation.is_observer == true { Text(L("你可以查看双方往来，不能发送消息。", "You can view this exchange, but cannot send messages.")).font(.caption).foregroundStyle(.secondary) }
                        if conversation.is_observer != true && conversation.dissolved_at == nil && conversation.visibility == "public" && conversation.is_member == false {
                            Button(L("加入群聊", "Join group")) { Task {
                                do { let _: Conversation = try await store.client.send("/im/v1/conversations/\(conversationID.pathComponent)/join", body: EmptyResponse()); await store.conversationUpdates.inspectConversation(conversationID); await store.conversationUpdates.loadConversations() }
                                catch { store.errors[conversationID] = error.localizedDescription }
                            } }.buttonStyle(.crewdenPrimary)
                        }
                    }.padding().frame(maxWidth: .infinity).background(.bar)
                } else {
                    ConversationComposerSection(
                        store: store,
                        conversationID: conversationID,
                        conversation: conversation,
                        commands: commands,
                        mentionDirectory: mentionDirectory,
                        editing: $composerEditing,
                        externalCommand: $composerCommand,
                        operationError: $operationError,
                        isOccluding: $composerOccluding,
                        onDidEnqueueSend: {
                            unreadAnchor.tripUserScroll()
                            unreadAnchor.clearBookmark()
                        }
                    )
                    .disabled(conversation == nil)
                }
            }
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { _, frame in
                visibilityTracker.updateBottomInset(frame)
            }
            .onDisappear {
                visibilityTracker.updateBottomInset(.zero)
            }
        }
        .background(NanoTheme.surface)
        .overlay(alignment: .top) { topFeedbackOverlay }
        .navigationDestination(isPresented: Binding(get: { threadRoot != nil }, set: { if !$0 { threadRoot = nil; targetReply = nil } })) {
            if let root = threadRoot, let conversation, !store.access.checkingAccess.contains(conversationID), !store.access.revokedChats.contains(conversationID) {
                ThreadView(store: store, conversation: conversation, root: root, targetReply: targetReply, openChat: openChat)
                    .id(root.id)
            }
        }
        .modifier(ChatWorkDestinations(navigation: work, store: store, conversation: conversation, openChat: openChat))
        .navigationDestination(item: $waitDestination) { target in
            AgentWorkView(client: store.client, agentID: target.agentID, canManage: target.canManage,
                          onOpenChat: openChat, sessionID: target.session, linkedTurnID: target.turn)
        }
        .task(id: location) {
            guard let target = location else { return }
            operationError = nil
            retryLocation = nil
            let revision = scrollState.beginLocation(target.messageID)
            do {
                let destination = try await store.locate(target)
                if !Task.isCancelled, store.messageLocation == target, scrollState.policy.revision == revision {
                    switch destination {
                    case .live:
                        history = nil
                        historyVisit = nil
                        updateReadingCallbacks(live: true)
                        flashRoot(target.messageID, revision: revision)
                    case .history(let page):
                        history = page
                        historyVisit = target.id
                        updateReadingCallbacks(live: false)
                        flashRoot(target.messageID, revision: revision)
                    case .thread(let root):
                        scrollState.endLocation(target.messageID, revision: revision, found: false)
                        targetReply = target.messageID
                        threadRoot = root
                    }
                }
            } catch {
                if !Task.isCancelled, store.messageLocation == target, scrollState.policy.revision == revision {
                    scrollState.endLocation(target.messageID, revision: revision, found: false)
                    if let api = error as? APIError, [403, 404].contains(api.status) {
                        operationError = L("原消息已删除或你已无权查看。", "The original message was deleted or is no longer accessible.")
                    } else {
                        operationError = error.localizedDescription
                        retryLocation = target
                    }
                    if history == nil && store.history.timelines[conversationID]?.isEmpty != false { await store.loadChat(conversationID) }
                }
            }
            if !Task.isCancelled, store.messageLocation == target { store.messageLocation = nil }
        }
        .task(id: copied) { if copied { try? await Task.sleep(for: .seconds(2)); if !Task.isCancelled { copied = false } } }
        .task(id: copiedLink) { if copiedLink { try? await Task.sleep(for: .seconds(2)); if !Task.isCancelled { copiedLink = false } } }
        .task(id: forwardedTarget?.id) { if forwardedTarget != nil { try? await Task.sleep(for: .seconds(4)); if !Task.isCancelled { forwardedTarget = nil } } }
        .sheet(item: $forwardingMessage) { targetMessage in
            if let conversation {
                ForwardMessageSheet(
                    store: store,
                    sourceConversation: conversation,
                    sourceMessage: targetMessage,
                    onForwarded: { target in forwardedTarget = target }
                )
            }
        }
        .chatContinuityTitle(conversation?.title ?? L("聊天", "Conversation"), store: store,
                             surface: .conversation(conversationID), signature: headerContact?.visibleSignature,
                             titleAction: headerAction, loadEarlier: loadEarlier)
        .modifier(ConversationContacts(store: store, conversation: conversation, openChat: openChat,
                                       card: $card, peer: $peer))
        .modifier(GroupMentionDirectoryModifier(
            client: store.client,
            active: conversation?.type == "group",
            scopeID: conversationID,
            directory: mentionDirectory
        ))
        .toolbar(.hidden, for: .tabBar)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                if let conv = conversation,
                   conv.type == "direct",
                   conv.is_observer != true,
                   conv.can_write != false,
                   let peer = conv.peerAgent,
                   peer.is_deleted != true {
                    ChatPermissionModeButton(
                        client: store.client,
                        agentID: peer.id,
                        variant: .pill,
                        isPersonal: peer.role == "personal"
                    )
                }
                if supportsConversationTasks {
                    Button { showConversationTasks = true } label: { Image(systemName: "checklist") }
                        .tint(NanoTheme.ink)
                        .accessibilityLabel(L("本会话任务", "Conversation tasks"))
                }
                NavigationLink {
                    let personalConversationID = store.inbox.conversations.first {
                        $0.type == "direct"
                            && $0.peerAgent?.role == "personal"
                            && $0.peerAgent?.is_deleted != true
                            && $0.participants.contains { $0.type == "user" && $0.id == store.user.id }
                    }?.id
                    ChatInfoView(store: store, conversationID: conversationID, personalConversationID: personalConversationID, openChat: openChat, openInbox: openInbox)
                } label: { Image(systemName: "ellipsis") }.tint(NanoTheme.ink).accessibilityLabel(L("聊天详情", "Conversation details"))
            }
        }
        .modifier(ConversationTasksSheetModifier(
            store: store,
            conversationID: conversationID,
            isPresented: $showConversationTasks,
            openChat: openChat
        ))
        .task(id: conversationID) {
            if location == nil { await store.openConversation(conversationID) }
            else { store.selectedID = conversationID }
            do { let result: ItemsPage<ChatCommandSet> = try await store.client.get("/im/v1/conversations/\(conversationID.pathComponent)/commands"); commands = result.items }
            catch { /* Commands are optional when a target device is offline; message sending remains available. */ }
        }
        .chatWorkContacts(client: store.client, user: store.user, conversationID: conversationID,
                          participants: conversation?.participants ?? [], messages: items.compactMap(\.message), contacts: $workContacts)
        .task(id: "\(conversationID)-\(phase == .active)") {
            guard phase == .active else { return }
            await store.interactionDrafts.foreground(activeConversation: store.selectedID)
            // One bounded recovery pass, never an offline retry loop.
            if store.interactionDrafts.failure(conversationID) != nil { _ = await store.flushDrafts(conversationID) }
            while !Task.isCancelled {
                // Visitors do not subscribe as members; recheck access while reading public history.
                let actions = Self.visitorPollingActions(for: conversation)
                if actions.inspectAccess {
                    await store.conversationUpdates.inspectConversation(conversationID)
                }
                if actions.reloadTimeline {
                    await store.loadChat(conversationID)
                }
                try? await Task.sleep(for: .seconds(3))
            }
        }
        .task(id: "\(conversationID)-\(store.pendingThreadTarget?.conversationID ?? "")-\(store.pendingThreadTarget?.rootMessageID ?? "")-\(items.count)") {
            if let resolved = await store.resolvePendingThreadRoot(conversationID: conversationID) {
                threadRoot = resolved
            }
        }
        .onChange(of: threadRoot?.id) { previous, next in
            if previous != nil, next == nil, history == nil, store.history.timelines[conversationID]?.isEmpty != false {
                Task { await store.loadChat(conversationID) }
            }
        }
        .task(id: store.composeRequest?.id) {
            guard let request = store.composeRequest, request.target == conversationID else { return }
            composerCommand = ComposerExternalCommand(kind: .focusOffset((request.text as NSString).length))
            store.composeRequest = nil
        }
        .onAppear {
            isAppeared = true
            if store.selectedID == nil { store.selectedID = conversationID }
        }
        .onDisappear {
            isAppeared = false
            if threadRoot == nil && store.selectedID == conversationID { store.selectedID = nil }
            cardPresentations.clear()
            // Leaving is a draft flush point: the next screen may be a different account.
            Task { await store.flushDrafts() }
        }
        .onChange(of: history.map { !store.canDisplayContext($0, in: conversationID) } ?? false) { _, invalid in
            if invalid {
                history = nil
                historyVisit = nil
                updateReadingCallbacks(live: true)
            }
        }
        .confirmationDialog(L("从这条回复创建新分支？", "Create a new branch from this reply?"), isPresented: Binding(get: { confirmFork != nil }, set: { if !$0 { confirmFork = nil } }), titleVisibility: .visible) {
            Button(L("创建分支", "Create branch")) { if let message = confirmFork { Task { await fork(message) } } }
        }
        .confirmationDialog(L("替换当前输入框中的草稿？", "Replace the current composer draft?"), isPresented: Binding(get: { confirmReeditKey != nil }, set: { if !$0 { confirmReeditKey = nil } }), titleVisibility: .visible) {
            Button(L("替换草稿", "Replace draft"), role: .destructive) {
                if let key = confirmReeditKey {
                    store.applyReeditToMainComposer(key)
                    confirmReeditKey = nil
                    composerCommand = ComposerExternalCommand(kind: .focusEnd)
                }
            }
            Button(L("取消", "Cancel"), role: .cancel) { confirmReeditKey = nil }
        }
    }

    private func optimisticRow(_ opt: OptimisticMessage) -> some View {
        OptimisticBubbleView(
            store: store,
            item: opt,
            participants: conversation?.participants ?? [],
            showSenderName: conversation?.type == "group" || conversation?.is_observer == true,
            onRetry: { store.retryOptimistic(opt.key) },
            onReedit: {
                if store.hasMainDraftConflict(conversationID) {
                    confirmReeditKey = opt.key
                } else {
                    store.applyReeditToMainComposer(opt.key)
                    composerCommand = ComposerExternalCommand(kind: .focusEnd)
                }
            },
            onDelete: { store.cancelOptimistic(opt.key) }
        )
        .background(ChatScrollGeometryMarker(adapter: scrollState.physicalGeometry, role: .row(opt.key)))
        .id(opt.key)
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { _, frame in
            scrollState.rowChanged(opt.key, frame: frame)
        }
        .onDisappear {
            scrollState.rowDisappeared(opt.key)
        }
    }

    private struct TailContentIdentity: Equatable {
        let messageIDs: [String]
        let tailAccessoryID: String?
    }

    private func activeTailAccessoryID(for items: [TimelineItem]) -> String? {
        if history?.next_cursor != nil {
            return ChatScrollEndpoint.newerTailID
        }
        if optimisticTail.isEmpty,
           let agent = conversation?.peerAgent,
           conversation?.is_observer != true,
           handlingLabel(items, agentID: agent.id) != nil {
            return ChatScrollEndpoint.handlingTailID
        }
        return nil
    }

    private func timelineScrollView(
        items: [TimelineItem],
        timestampIDs: Set<String>,
        timelinePhase: ChatTimelinePhase
    ) -> some View {
        ScrollViewReader { proxy in
            timelineScrollBase(items: items, timestampIDs: timestampIDs, timelinePhase: timelinePhase, proxy: proxy)
                .onChange(of: scrollState.showLatest) { _, awayFromBottom in
                    if !awayFromBottom { unseenCount = 0 }
                }
                .onChange(of: conversationID) { oldID, newID in
                    if oldID != newID {
                        store.history.clearUnreadAnchor(for: oldID)
                    }
                    resetUnseenTracking()
                    lastWatermarkMessageID = nil
                    visibleRootIDs = []
                    bottomVisibleRootIDs = []
                    visibilityTracker.reset()
                    let expectingUnread = (conversation?.unreadSegments().main ?? 0) > 0
                    unreadAnchor.reset(
                        scopeKey: newID,
                        expectingUnread: expectingUnread,
                        hasExplicitTarget: location != nil || history != nil
                    )
                    scrollState.deferAutoLatest = unreadAnchor.shouldDeferBottomAnchor
                }
                .onChange(of: unreadAnchorEvalKey(in: items), initial: true) { _, key in
                    evaluateUnreadAnchor(key)
                }
                .onChange(of: items.compactMap { $0.message?.id }, initial: true) { _, ids in
                    trackUnseenIncomingMessages(items)
                    visibilityTracker.prune(validIDs: Set(ids))
                    submitVisibleReadReceipts(in: items)
                }
                .onChange(of: visibleRootIDs) { _, _ in
                    submitVisibleReadReceipts(in: items)
                }
                .onChange(of: canSendReadReceipts) { _, active in
                    if active {
                        submitVisibleReadReceipts(in: items)
                    }
                }
                .task(id: readWatermarkTrigger(in: items)) {
                    let trigger = readWatermarkTrigger(in: items)
                    guard trigger.canMark, let messageID = trigger.messageID else { return }
                    if lastWatermarkMessageID == messageID && trigger.unreadCount == 0 { return }
                    if await store.readStatus.markRead(conversationID, messageID: messageID, receiptMessageIDs: []) {
                        lastWatermarkMessageID = messageID
                    }
                }
                .onChange(of: conversationUnreadThreads.map(\.root_message_id)) { _, activeRootIDs in
                    let activeSet = Set(activeRootIDs)
                    switch jumpStatus {
                    case .failed(let targetRootID), .limitExceeded(let targetRootID):
                        if !activeSet.contains(targetRootID) { jumpStatus = .idle }
                    case .idle, .loading:
                        break
                    }
                }
                .onChange(
                    of: TailContentIdentity(
                        messageIDs: items.compactMap { $0.message?.id } + optimisticTail.map(\.key),
                        tailAccessoryID: activeTailAccessoryID(for: items)
                    ),
                    initial: true
                ) { _, content in
                    scrollState.contentChanged(
                        orderedMessageIDs: content.messageIDs,
                        tailAccessoryID: content.tailAccessoryID
                    )
                }
                .onChange(of: store.history.restoreReadingPositions[conversationID]) { _, anchor in
                    if let anchor, history == nil {
                        scrollState.restore(anchor)
                        store.history.restoreReadingPositions[conversationID] = nil
                    }
                }
                .onChange(of: cardIdentities(in: items)) { _, identities in cardPresentations.prune(identities) }
                .onChange(of: store.interactionEpoch) { _, _ in cardPresentations.clear() }
                .onChange(of: store.selectedID) { _, id in
                    if id != conversationID { cardPresentations.clear() }
                }
                .onReceive(NotificationCenter.default.publisher(for: UIApplication.didReceiveMemoryWarningNotification)) { _ in
                    cardPresentations.releaseOffscreen()
                    store.uploads.localMediaImages.clear()
                }
                .onAppear {
                    // The coordinator lives in this view's state. Its callbacks must not retain that state.
                    updateReadingCallbacks(live: history == nil)
                    visibilityTracker.onVisibleIDsChanged = { ids in
                        visibleRootIDs = ids
                    }
                    visibilityTracker.onBottomVisibleIDsChanged = { ids in
                        bottomVisibleRootIDs = ids
                    }
                    visibleRootIDs = visibilityTracker.visibleIDs
                    bottomVisibleRootIDs = visibilityTracker.bottomVisibleIDs
                    scrollAttachment = scrollState.attachMessageScroller { id, anchor in
                        var transaction = Transaction(animation: nil)
                        transaction.disablesAnimations = true
                        withTransaction(transaction) {
                            if anchor == .bottom { proxy.scrollTo(ChatScrollEndpoint.latest, anchor: .bottom) }
                            else { proxy.scrollTo(id, anchor: anchor) }
                        }
                    }
                    submitVisibleReadReceipts(in: items)
                }
                .onDisappear {
                    visibilityTracker.onVisibleIDsChanged = nil
                    visibilityTracker.onBottomVisibleIDsChanged = nil
                    visibilityTracker.reset()
                    store.history.clearUnreadAnchor(for: conversationID)
                    if let scrollAttachment { scrollState.detachMessageScroller(scrollAttachment) }
                    scrollAttachment = nil
                }
        }
    }

    private func timelineScrollBase(
        items: [TimelineItem],
        timestampIDs: Set<String>,
        timelinePhase: ChatTimelinePhase,
        proxy: ScrollViewProxy
    ) -> some View {
        ScrollView {
            timelineListContent(items: items, timestampIDs: timestampIDs, timelinePhase: timelinePhase)
        }
        .background(ChatScrollGeometryMarker(adapter: scrollState.physicalGeometry, role: .viewport))
        .scrollDismissesKeyboard(.interactively)
        .contentMargins(ChatScrollEndpoint.contentMargin, for: .scrollContent)
        .defaultScrollAnchor((location == nil && !unreadAnchor.shouldDeferBottomAnchor) ? .bottom : .top, for: .initialOffset)
        .defaultScrollAnchor(.top, for: .alignment)
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { _, frame in
            scrollState.viewportChanged(frame)
            visibilityTracker.updateViewport(frame)
        }
        .onScrollGeometryChange(for: ScrollGeometry.self) { $0 } action: { _, geometry in
            scrollState.geometryChanged(geometry)
        }
        .onScrollPhaseChange { _, phase, context in
            if phase == .tracking || phase == .interacting {
                if unreadAnchor.tripUserScroll() {
                    scrollState.deferAutoLatest = false
                }
            }
            scrollState.phaseChanged(phase, geometry: context.geometry)
        }
        .overlay(alignment: .top) {
            VStack(spacing: 6) {
                if location != nil {
                    ProgressView(L("正在定位原文", "Finding original message")).font(.caption)
                        .padding(8).background(.regularMaterial, in: Capsule())
                } else if let jumpTarget = activeJumpTarget(in: items), jumpTarget.direction == .above {
                    unreadThreadJumpPill(jumpTarget, proxy: proxy)
                        .padding(.top, copied ? 48 : 8)
                }
            }
        }
        .overlay(alignment: .bottomLeading) {
            bottomUnreadJumpOverlay(items: items, proxy: proxy)
        }
        .overlay(alignment: .bottomTrailing) {
            let remainingUnread = ChatUnreadAnchorMetrics.countUnreadBelowViewport(
                messages: items.compactMap(\.message),
                entryFirstUnreadID: unreadAnchor.entryFirstUnreadID,
                lastWatermarkID: lastWatermarkMessageID,
                bottomVisibleIDs: bottomVisibleRootIDs,
                selfUserID: store.user.id
            )
            LatestMessagesButton(
                scroll: scrollState,
                locating: location != nil || history != nil,
                unseenCount: history == nil && location == nil ? max(unseenCount, remainingUnread) : 0,
                action: handleLatestMessagesTap
            )
        }
    }

    private func timelineListContent(
        items: [TimelineItem],
        timestampIDs: Set<String>,
        timelinePhase: ChatTimelinePhase
    ) -> some View {
        LazyVStack(alignment: .leading, spacing: ChatScrollEndpoint.rowSpacing) {
            // A confirmed access loss is not a missing cache or a connection
            // problem; the dedicated revocation notice below owns that state.
            if items.isEmpty && optimisticTail.isEmpty && !store.access.revokedChats.contains(conversationID)
                && !store.access.checkingAccess.contains(conversationID) {
                if timelinePhase == .needsConnection || timelinePhase == .failed {
                    VStack(spacing: 8) {
                        Label(timelinePhase == .needsConnection ? L("需要连接后才能读取内容", "A connection is needed to read this conversation") : L("无法读取聊天内容", "Could not load this conversation"), systemImage: timelinePhase == .needsConnection ? "antenna.radiowaves.left.and.right" : "exclamationmark.circle")
                            .font(.callout)
                        Text(store.readFailureBody(.timeline(conversationID)))
                            .font(.caption).foregroundStyle(.secondary)
                        Button(L("重试", "Retry")) { Task { await store.loadChat(conversationID) } }
                            .buttonStyle(.crewdenSecondary)
                    }.frame(maxWidth: .infinity).padding(.vertical, 24)
                } else if timelinePhase == .empty {
                    ConversationEmptyStartersSection(
                        store: store,
                        conversationID: conversationID,
                        conversation: conversation
                    )
                } else {
                    ProgressView(L("正在加载聊天…", "Loading conversation…")).frame(maxWidth: .infinity).padding(.vertical, 24)
                }
            }
            if history == nil && !store.access.checkingAccess.contains(conversationID) && store.history.olderNeedsNetwork.contains(conversationID) {
                // B2: the local window was trimmed; offline scrolling must not be
                // mistaken for "this is the beginning of the conversation".
                Text(L("更早消息需要连接后才能读取", "Earlier messages need a connection")).font(.caption).foregroundStyle(NanoTheme.muted).frame(maxWidth: .infinity)
            }
            if !store.access.checkingAccess.contains(conversationID) && (history == nil ? store.history.before[conversationID] != nil : history?.previous_cursor != nil) {
                Button(L("更早的消息", "Earlier messages")) {
                    Task { await loadEarlier() }
                }.buttonStyle(.crewdenChip).disabled(loadingHistory).frame(maxWidth: .infinity)
                if loadingHistory { ProgressView(L("正在加载历史…", "Loading history…")).frame(maxWidth: .infinity) }
            }
            ForEach(items, id: \.id) { item in
                if let message = item.message {
                    timelineRow(message, showTimestamp: timestampIDs.contains(message.id))
                        .id(store.outbox.visualKey(for: message))
                } else {
                    Label(L("Agent 配置已更新", "Agent configuration updated"), systemImage: "slider.horizontal.3").font(.caption).foregroundStyle(.secondary).id(item.id)
                }
            }
            ForEach(optimisticTail) { opt in
                optimisticRow(opt)
            }
            if optimisticTail.isEmpty, let agent = conversation?.peerAgent, conversation?.is_observer != true,
               let label = handlingLabel(items, agentID: agent.id) {
                HStack(spacing: 8) {
                    AvatarView(id: .actor(agent), size: 24)
                    if label.waiting, let current = store.currentWait {
                        waitLabel(current.wait, received: current.received, agentID: agent.id)
                    } else {
                        Text(label.text).font(.caption).foregroundStyle(.secondary)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(ChatScrollGeometryMarker(adapter: scrollState.physicalGeometry, role: .row(ChatScrollEndpoint.handlingTailID)))
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { _, frame in
                    scrollState.rowChanged(ChatScrollEndpoint.handlingTailID, frame: frame)
                }
                .onDisappear {
                    scrollState.rowDisappeared(ChatScrollEndpoint.handlingTailID)
                }
            }
            if history?.next_cursor != nil {
                Button(L("较新的消息", "Newer messages")) { Task { await extendContext(.after) } }
                    .buttonStyle(.crewdenChip).disabled(loadingHistory)
                    .background(ChatScrollGeometryMarker(adapter: scrollState.physicalGeometry, role: .row(ChatScrollEndpoint.newerTailID)))
                    .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { _, frame in
                        scrollState.rowChanged(ChatScrollEndpoint.newerTailID, frame: frame)
                    }
                    .onDisappear {
                        scrollState.rowDisappeared(ChatScrollEndpoint.newerTailID)
                    }
            }
            Color.clear.frame(height: ChatScrollEndpoint.markerHeight).id(ChatScrollEndpoint.latest)
        }
        .background(ChatScrollGeometryMarker(adapter: scrollState.physicalGeometry, role: .content))
    }

    @ViewBuilder
    private func bottomUnreadJumpOverlay(items: [TimelineItem], proxy: ScrollViewProxy) -> some View {
        if let jumpTarget = activeJumpTarget(in: items), jumpTarget.direction == .below {
            let showBottomRight = scrollState.showLatest || location != nil || history != nil || unseenCount > 0
            let trailingClearance: CGFloat = !showBottomRight
                ? 12
                : (unseenCount > 0 && history == nil && location == nil ? 156 : 72)
            unreadThreadJumpPill(jumpTarget, proxy: proxy)
                .padding(.leading, 12)
                .padding(.trailing, trailingClearance)
                .padding(.bottom, 12)
        }
    }

    private func handleLatestMessagesTap() {
        unreadAnchor.tripUserScroll()
        scrollState.deferAutoLatest = false
        unseenCount = 0
        if history != nil || location != nil {
            history = nil
            historyVisit = nil
            updateReadingCallbacks(live: true)
            retryLocation = nil
            operationError = nil
            store.messageLocation = nil
            Task { await store.loadChat(conversationID) }
        }
        scrollState.latest()
    }

    private func resetUnseenTracking() {
        unseenCount = 0
        seenLiveMessageIDs = []
        lastKnownTailID = nil
        seenLiveInitialized = false
    }

    private func trackUnseenIncomingMessages(_ items: [TimelineItem]) {
        guard history == nil else { return }
        let liveMessages = items.compactMap(\.message)
        guard !liveMessages.isEmpty else { return }
        if !seenLiveInitialized {
            seenLiveMessageIDs = Set(liveMessages.map(\.id))
            lastKnownTailID = liveMessages.last?.id
            seenLiveInitialized = true
            return
        }
        if let prevTail = lastKnownTailID,
           let prevIdx = liveMessages.lastIndex(where: { $0.id == prevTail }),
           prevIdx + 1 < liveMessages.count {
            let newTail = liveMessages[(prevIdx + 1)...]
            let incoming = newTail.filter { msg in
                !seenLiveMessageIDs.contains(msg.id)
                    && msg.sender_user_id != store.user.id
                    && msg.sender.id != store.user.id
                    && !msg.isSystemMessage
            }
            if !incoming.isEmpty {
                if scrollState.showLatest {
                    unseenCount += incoming.count
                }
                if !scrollState.atBottom || phase != .active {
                    unreadAnchor.recordLiveUnreadBookmark(incoming[0].id)
                }
            }
        }
        seenLiveMessageIDs.formUnion(liveMessages.map(\.id))
        lastKnownTailID = liveMessages.last?.id
    }

    private func loadEarlier() async {
        if history != nil { await extendContext(.before); return }
        guard !loadingHistory else { return }
        let revision = scrollState.paginationStarted()
        loadingHistory = true
        await store.loadChat(conversationID, older: true)
        scrollState.paginationFinished(revision: revision)
        loadingHistory = false
    }

    private func updateReadingCallbacks(live: Bool) {
        // A disjoint historical window has no cursor in the durable live timeline.
        guard live else {
            scrollState.invalidateRestoration = nil
            scrollState.readingAnchorChanged = nil
            return
        }
        scrollState.invalidateRestoration = { [weak store, conversationID] in store?.history.recordReadingPosition(nil, in: conversationID) }
        scrollState.readingAnchorChanged = { [weak store, conversationID] in store?.history.recordReadingPosition($0, in: conversationID) }
    }

    private func refreshMessage(_ id: String) async {
        guard let visit = historyVisit, let page = history else { await store.loadChat(conversationID); return }
        do {
            let detail: MessageDetailEnvelope = try await store.client.get("/im/v1/conversations/\(conversationID.pathComponent)/messages/\(id.pathComponent)")
            guard historyVisit == visit, !Task.isCancelled, detail.execution_cleanup_revision == page.execution_cleanup_revision,
                  store.canDisplayContext(page, in: conversationID),
                  let index = history?.items.firstIndex(where: { $0.message?.id == id }) else { return }
            if detail.message.requiresRecipientReceipt(for: store.user.id) {
                store.receipts.confirmMessageDelivery([detail.message.id], client: store.client)
            }
            history?.items[index].message = detail.message
            operationError = nil
        } catch {
            guard historyVisit == visit, !Task.isCancelled else { return }
            operationError = error.localizedDescription
            if [403, 404].contains((error as? APIError)?.status ?? 0) {
                history?.items.removeAll { $0.id == id || $0.before_message_id == id }
                await store.conversationUpdates.inspectConversation(conversationID)
            }
        }
    }

    private func extendContext(_ direction: MessageContextPage.Direction) async {
        guard let current = history, let visit = historyVisit, !loadingHistory,
              let cursor = direction == .before ? current.previous_cursor : current.next_cursor else { return }
        loadingHistory = true
        defer { loadingHistory = false }
        let revision = scrollState.paginationStarted()
        do {
            let page = try await store.readMessageContext(conversationID, cursor: cursor, direction: direction)
            guard visit == historyVisit, store.canDisplayContext(current, in: conversationID) else { return }
            history?.extend(with: page, direction: direction)
            operationError = nil
            scrollState.paginationFinished(revision: revision)
        } catch {
            if !Task.isCancelled, visit == historyVisit { operationError = error.localizedDescription }
        }
    }

    private func canDecideOperation(_ message: ChatMessage) -> Bool {
        guard message.pa_operation != nil, message.conversation_id == conversationID,
              message.thread_root_message_id == nil, history == nil, let conversation,
              conversation.type == "direct", conversation.is_observer != true, conversation.is_member != false,
              let peer = conversation.peerAgent, peer.id == message.sender.id,
              peer.role == "personal", peer.is_deleted != true else { return false }
        return conversation.participants.contains { $0.type == "user" && $0.id == store.user.id }
    }

    private func timelineRow(_ message: ChatMessage, showTimestamp: Bool) -> some View {
        VStack(spacing: 12) {
            if showTimestamp, let date = nanoDate(message.created_at) {
                Text(date, format: Calendar.current.isDateInToday(date) ? .dateTime.hour().minute() : .dateTime.year().month().day().hour().minute())
                    .font(.caption2).foregroundStyle(NanoTheme.muted).frame(maxWidth: .infinity)
            }
            if unreadAnchor.entryFirstUnreadID == message.id {
                ChatUnreadDividerView(accessibilityID: "chat.unreadDivider")
                    .id("chat.unreadDivider")
            }
            ChatMessageView(
                client: store.client,
                chat: store,
                message: message,
                selfID: store.user.id,
                participants: conversation?.participants ?? [],
                showSenderName: conversation?.type == "group" || conversation?.is_observer == true,
                readOnly: conversation?.can_write == false,
                presentations: cardPresentations,
                scroll: scrollState,
                openActivity: work.activityAction(for: message, contact: workContacts[message.sender.id]),
                openCard: cardAction(message),
                onLongPressMention: quickMentionAction(message),
                onQuoteSelection: (conversation?.can_write != false && conversation != nil && message.availableReply != nil)
                    ? { excerpt in
                        guard let reply = message.availableReply(quotedText: excerpt) else { return }
                        store.setReply(conversationID, reply)
                        composerCommand = ComposerExternalCommand(kind: .focusCurrentSelection)
                    }
                    : nil,
                onOpenThreadFromSelection: (conversation?.can_write != false && conversation?.external_source == nil && message.canStartThread)
                    ? { threadRoot = message }
                    : nil,
                contextMenuActions: { AnyView(messageActions(message)) },
                composerEditing: composerEditing,
                onCardFocus: { composerEditing = false },
                operationChat: canDecideOperation(message) ? openChat : nil,
                refreshed: { Task { await refreshMessage(message.id) } }
            )
            if !message.isSystemMessage, let thread = message.thread {
                TopicEntryButton(summary: thread, trailing: message.sender.id == store.user.id, participants: conversation?.participants ?? []) { threadRoot = message }
            }
        }
            .background(ChatScrollGeometryMarker(adapter: scrollState.physicalGeometry, role: .row(message.id)))
            .id(message.id)
            .accessibilityElement(children: .contain)
            .accessibilityActions { if !message.isSystemMessage { messageActions(message) } }
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { _, frame in
                scrollState.rowChanged(message.id, frame: frame)
                visibilityTracker.rowChanged(message.id, frame: frame)
            }
            .onDisappear {
                scrollState.rowDisappeared(message.id)
                visibilityTracker.rowDisappeared(message.id)
            }
            .background(
                RoundedRectangle(cornerRadius: 12)
                    .fill(highlightedRootID == message.id ? NanoTheme.accent.opacity(0.14) : .clear)
            )
            .animation(.easeInOut(duration: 0.25), value: highlightedRootID == message.id)
    }

    private func submitVisibleReadReceipts(in items: [TimelineItem]) {
        guard canSendReadReceipts else { return }
        let ids = ChatVisibleReceiptTracker.receiptMessageIDs(
            visibleIDs: visibleRootIDs,
            in: items.compactMap(\.message),
            selfUserID: store.user.id
        )
        if !ids.isEmpty {
            store.receipts.confirmMessageRead(ids, client: store.client)
        }
    }

    private func unreadAnchorEvalKey(in items: [TimelineItem]) -> UnreadAnchorEvalKey {
        let serverEntry = store.history.initialFirstUnreadMessageID[conversationID]
        return UnreadAnchorEvalKey(
            conversationID: conversationID,
            serverHydrated: serverEntry != nil,
            serverFirstUnreadID: serverEntry ?? nil,
            loadedIDs: items.compactMap { $0.message?.id },
            hasMoreOlder: store.history.before[conversationID] != nil,
            loadingHistory: loadingHistory,
            hasExplicitTarget: location != nil || history != nil
        )
    }

    private func evaluateUnreadAnchor(_ key: UnreadAnchorEvalKey) {
        if key.hasExplicitTarget {
            unreadAnchor.applyExplicitTarget()
            scrollState.deferAutoLatest = false
            return
        }
        let action = unreadAnchor.evaluate(
            firstUnreadMessageID: key.serverFirstUnreadID,
            serverHydrated: key.serverHydrated,
            loadedMessageIDs: key.loadedIDs,
            hasMoreOlder: key.hasMoreOlder,
            isLoadingOlder: key.loadingHistory,
            maxAutoPages: 3
        )
        scrollState.deferAutoLatest = unreadAnchor.shouldDeferBottomAnchor
        switch action {
        case .anchor(let targetID):
            let targetIdx = key.loadedIDs.firstIndex(of: targetID)
            let hasAboveUnreadThread = conversationUnreadThreads.contains { thread in
                guard let rootIdx = key.loadedIDs.firstIndex(of: thread.root_message_id) else {
                    return true
                }
                guard let targetIdx else { return true }
                return rootIdx < targetIdx
            }
            let topClearance: CGFloat = hasAboveUnreadThread ? 56 : 12
            scrollState.anchorToUnreadTop(targetID, scrollTargetID: targetID, topClearance: topClearance)
            Task { @MainActor in
                await Task.yield()
                await Task.yield()
                unreadAnchor.finishSettling()
            }
        case .fetchOlder:
            Task { await loadEarlier() }
        case .none:
            break
        }
    }

    private func readWatermarkTrigger(in items: [TimelineItem]) -> ReadWatermarkTrigger {
        let canMark = canSendReadReceipts && history == nil && !unreadAnchor.shouldSuppressInitialRead
        let messages = items.compactMap(\.message)
        let candidate: String?
        if !canMark {
            candidate = nil
        } else if scrollState.atBottom {
            candidate = ChatVisibleReceiptTracker.latestBottomVisibleMessageID(
                bottomVisibleIDs: bottomVisibleRootIDs,
                in: messages
            ) ?? messages.last(where: { !$0.id.contains(":relay:") })?.id
        } else {
            candidate = ChatVisibleReceiptTracker.latestBottomVisibleMessageID(
                bottomVisibleIDs: bottomVisibleRootIDs,
                in: messages
            )
        }
        let messageID: String?
        if let candidate {
            if ChatUnreadAnchorMetrics.isMonotonicAdvance(candidateID: candidate, after: lastWatermarkMessageID, in: messages) {
                messageID = candidate
            } else if candidate == lastWatermarkMessageID && scrollState.atBottom && (conversation?.unreadSegments().main ?? 0) > 0 {
                messageID = candidate
            } else {
                messageID = nil
            }
        } else {
            messageID = nil
        }
        return ReadWatermarkTrigger(
            conversationID: conversationID,
            messageID: messageID,
            canMark: canMark,
            online: store.connection.isOnline,
            unreadCount: conversation?.unreadSegments().main ?? conversation?.unread_count ?? 0
        )
    }

    @ViewBuilder
    private func unreadThreadJumpPill(_ target: UnreadThreadJumpTarget, proxy: ScrollViewProxy) -> some View {
        let count = target.totalUnreadThreads
        let label = L("\(count) 条未读话题", count == 1 ? "1 unread thread" : "\(count) unread threads")
        HStack(spacing: 6) {
            switch jumpStatus {
            case .loading:
                ProgressView().controlSize(.mini).tint(Color("Surface"))
                Text(L("正在加载未读话题…", "Loading unread thread…"))
                    .font(.caption.weight(.semibold))
            case .failed(let rootID):
                Text(L("历史加载失败", "Could not load history"))
                    .font(.caption.weight(.semibold))
                Button(L("重试", "Retry")) {
                    Task { await jumpToUnreadThread(rootID, proxy: proxy) }
                }
                .font(.caption.bold())
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .background(.white.opacity(0.22), in: Capsule())
            case .limitExceeded(let rootID):
                Text(L("该话题位置较早", "Older unread thread"))
                    .font(.caption.weight(.semibold))
                Button(L("打开话题", "Open thread")) {
                    Task { await openUnreadThreadFallback(rootID) }
                }
                .font(.caption.bold())
                .padding(.horizontal, 8)
                .padding(.vertical, 3)
                .background(.white.opacity(0.22), in: Capsule())
            case .idle:
                Button {
                    Task { await jumpToUnreadThread(target.targetRootID, proxy: proxy) }
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: target.direction == .below ? "arrow.down" : "arrow.up")
                            .font(.caption2.bold())
                        Text(label).font(.caption.weight(.semibold))
                    }
                }
                .buttonStyle(.plain)
            }
            Button {
                jumpStatus = .idle
                dismissedJump = (conversationID: conversationID, count: count)
            } label: {
                Image(systemName: "xmark")
                    .font(.caption2.bold())
                    .padding(4)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L("收起未读话题提示", "Dismiss unread threads notice"))
        }
        .foregroundStyle(Color("Surface"))
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(NanoTheme.accent, in: Capsule())
        .shadow(color: .black.opacity(0.18), radius: 6, y: 2)
    }

    private func flashRoot(_ rootID: String, revision: Int) {
        scrollState.endLocation(rootID, revision: revision, found: true)
        withAnimation(.easeInOut(duration: 0.25)) {
            highlightedRootID = rootID
        }
        Task {
            try? await Task.sleep(for: .milliseconds(1800))
            if highlightedRootID == rootID { highlightedRootID = nil }
        }
    }

    private func jumpToUnreadThread(_ rootID: String, proxy _: ScrollViewProxy) async {
        if case .loading = jumpStatus { return }
        let revision = scrollState.beginLocation(rootID)
        if items.contains(where: { $0.message?.id == rootID }) {
            jumpStatus = .idle
            flashRoot(rootID, revision: revision)
            return
        }
        jumpStatus = .loading(rootID)
        let maxPages = 20
        for _ in 0..<maxPages {
            while loadingHistory && !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(50))
            }
            if Task.isCancelled {
                jumpStatus = .idle
                scrollState.endLocation(rootID, revision: revision, found: false)
                return
            }
            if items.contains(where: { $0.message?.id == rootID }) {
                jumpStatus = .idle
                flashRoot(rootID, revision: revision)
                return
            }
            guard let previousCursor = store.history.before[conversationID] else {
                jumpStatus = .limitExceeded(rootID)
                scrollState.endLocation(rootID, revision: revision, found: false)
                return
            }
            loadingHistory = true
            await store.loadChat(conversationID, older: true)
            loadingHistory = false
            if store.transport.continuity.readFailures[.earlier(conversationID)] != nil {
                jumpStatus = .failed(rootID)
                scrollState.endLocation(rootID, revision: revision, found: false)
                return
            }
            if items.contains(where: { $0.message?.id == rootID }) {
                jumpStatus = .idle
                flashRoot(rootID, revision: revision)
                return
            }
            if store.history.before[conversationID] == previousCursor {
                jumpStatus = .limitExceeded(rootID)
                scrollState.endLocation(rootID, revision: revision, found: false)
                return
            }
        }
        jumpStatus = .limitExceeded(rootID)
        scrollState.endLocation(rootID, revision: revision, found: false)
    }

    private func openUnreadThreadFallback(_ rootID: String) async {
        jumpStatus = .idle
        if let loaded = items.compactMap(\.message).first(where: { $0.id == rootID }) {
            threadRoot = loaded
            return
        }
        store.pendingThreadTarget = .init(conversationID: conversationID, rootMessageID: rootID)
        if let resolved = await store.resolvePendingThreadRoot(conversationID: conversationID) {
            threadRoot = resolved
        }
    }

    @ViewBuilder private var topFeedbackOverlay: some View {
        if copied {
            Label(L("已复制正文", "Message copied"), systemImage: "checkmark.circle.fill")
                .font(.callout).padding(12).background(.regularMaterial, in: Capsule()).padding(.top, 8)
        } else if copiedLink {
            Label(L("已复制链接", "Link copied"), systemImage: "link.circle.fill")
                .font(.callout).padding(12).background(.regularMaterial, in: Capsule()).padding(.top, 8)
        } else if let target = forwardedTarget {
            HStack(spacing: 10) {
                Label(L("已转发至 \(target.title)", "Forwarded to \(target.title)"), systemImage: "checkmark.circle.fill")
                    .font(.callout)
                Button(L("前往查看", "Open")) {
                    forwardedTarget = nil
                    openChat(target.id)
                }
                .font(.callout.weight(.semibold))
            }
            .padding(.horizontal, 14).padding(.vertical, 10)
            .background(.regularMaterial, in: Capsule())
            .padding(.top, 8)
        }
    }

    @ViewBuilder private func messageActions(_ message: ChatMessage) -> some View {
        if let conversation, conversation.can_write != false, conversation.external_source == nil, message.canStartThread {
            Button(L("在话题中回复", "Reply in thread"), systemImage: "bubble.left.and.bubble.right") { threadRoot = message }
        }
        Button(L("复制正文", "Copy message"), systemImage: "doc.on.doc") {
            if message.content.isEmpty, let sticker = message.sticker {
                UIPasteboard.general.string = DefaultEmojiCatalog.shared.formatStickerPreview(sticker)
            } else {
                UIPasteboard.general.string = MarkdownContent.copy(ChatText.display(message.content, participants: conversation?.participants ?? []))
            }
            copied = true
        }
        if message.canShare {
            Button(L("复制链接", "Copy link"), systemImage: "link") {
                UIPasteboard.general.string = MessageReferenceParser.canonicalURLString(
                    origin: store.client.baseURL,
                    conversationID: conversationID,
                    messageID: message.id,
                    threadRootMessageID: message.thread_root_message_id
                )
                copiedLink = true
            }
            Button(L("转发", "Forward"), systemImage: "arrowshape.turn.up.right") {
                forwardingMessage = message
            }
        }
        if conversation?.can_write != false, conversation != nil,
           let reply = message.availableReply {
            Button(L("引用", "Quote reply"), systemImage: "quote.opening") {
                store.setReply(conversationID, reply)
                composerCommand = ComposerExternalCommand(kind: .focusCurrentSelection)
            }
        }
        MessageWorkButton(action: work.workAction(for: message, contact: workContacts[message.sender.id], user: store.user))
        if conversation?.can_write != false, conversation?.category == "agent", message.sender.type == "agent", message.kernel_message_id != nil, message.delivery_status == "completed" {
            Button(L("从这里分支", "Fork from here"), systemImage: "arrow.triangle.branch") { confirmFork = message }
        }
    }
    private func fork(_ message: ChatMessage) async {
        do {
            let chat: Conversation = try await store.client.send("/im/v1/conversations/\(conversationID.pathComponent)/fork", body: ["fork_message_id": message.id])
            confirmFork = nil; await store.conversationUpdates.loadConversations(); openChat(chat.id)
        } catch { operationError = error.localizedDescription }
    }
}

struct ComposerExternalCommand: Equatable {
    enum Kind: Equatable {
        case appendMention(ActorRef)
        case focusCurrentSelection
        case focusEnd
        case focusOffset(Int)
    }
    let id = UUID()
    let kind: Kind

    /// Consume an external command at most once across `.onChange(..., initial: true)` re-appearances and child remounts.
    static func consume(
        _ pending: inout ComposerExternalCommand?,
        lastAppliedID: inout UUID?
    ) -> ComposerExternalCommand? {
        guard let command = pending else { return nil }
        pending = nil
        guard lastAppliedID != command.id else { return nil }
        lastAppliedID = command.id
        return command
    }
}

private struct ConversationEmptyStartersSection: View {
    let store: ChatStore
    let conversationID: String
    let conversation: Conversation?

    var body: some View {
        let draftText = store.composer.drafts[conversationID] ?? ""
        let draftPhotos = store.uploads.draftPhotos[conversationID] ?? []
        let uploads = store.uploads.uploadDrafts[conversationID] ?? []
        ConversationStarters(
            store: store,
            conversation: conversation,
            canStart: draftText.isEmpty && draftPhotos.isEmpty && uploads.isEmpty
        ) { text in
            guard (store.composer.drafts[conversationID] ?? "").isEmpty else { return }
            store.setDraft(conversationID, text)
        }
    }
}

/// Isolated child view for composer drafts, cursor selection, attachments, and `@`/`/` completion so
/// keystroke mutations in `@Observable ChatStore` do not invalidate `ConversationView.body` or the timeline.
private struct ConversationComposerSection: View {
    private static let maxDraftPhotos = 9

    @Bindable var store: ChatStore
    let conversationID: String
    let conversation: Conversation?
    let commands: [ChatCommandSet]
    let mentionDirectory: ContactDirectoryPages
    @Binding var editing: Bool
    @Binding var externalCommand: ComposerExternalCommand?
    @Binding var operationError: String?
    @Binding var isOccluding: Bool
    let onDidEnqueueSend: () -> Void

    @Environment(\.openURL) private var openURL
    @State private var voice = VoiceDraft()
    @State private var pickedPhotos: [PhotosPickerItem] = []
    @State private var previewDraftImage: UIImage?
    @State private var pickingPhoto = false
    @State private var showEmojiPicker = false
    @State private var importing = false
    @State private var selection = NSRange(location: 0, length: 0)
    @State private var composing = false
    @State private var focusRequest: ComposerFocusRequest?
    @State private var lastAppliedCommandID: UUID?
    @State private var dismissedCompletion = false
    @ScaledMetric(relativeTo: .body) private var mentionRowHeight = 48.0
    @ScaledMetric(relativeTo: .body) private var commandRowHeight = 80.0

    private var draftPhotos: [DraftPhoto] { store.uploads.draftPhotos[conversationID] ?? [] }
    private var remainingPhotoSlots: Int { max(0, Self.maxDraftPhotos - draftPhotos.count) }
    private var uploads: [AttachmentUpload] { store.uploads.uploadDrafts[conversationID] ?? [] }
    private var uploading: Bool { uploads.contains(where: \.uploading) }
    private var draft: Binding<String> {
        Binding(get: { store.composer.drafts[conversationID] ?? "" }, set: { store.setDraft(conversationID, $0) })
    }
    private var draftTaskLinks: Binding<[DraftTaskLink]> {
        Binding(
            get: { store.composer.draftTaskLinks[conversationID] ?? [] },
            set: { store.setDraft(conversationID, store.composer.drafts[conversationID] ?? "", taskLinks: $0, emojis: store.composer.draftEmojis[conversationID] ?? []) }
        )
    }
    private var draftEmojis: Binding<[DraftEmoji]> {
        Binding(
            get: { store.composer.draftEmojis[conversationID] ?? [] },
            set: { store.setDraft(conversationID, store.composer.drafts[conversationID] ?? "", taskLinks: store.composer.draftTaskLinks[conversationID] ?? [], emojis: $0) }
        )
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let reply = store.composer.replies[conversationID] {
                HStack {
                    ChatReplyLabel(reply: reply, participants: conversation?.participants ?? [])
                    Spacer()
                    Button { store.setReply(conversationID, nil) } label: { Image(systemName: "xmark.circle.fill") }
                        .foregroundStyle(.secondary).accessibilityLabel(L("取消引用", "Remove quote"))
                }
            }
            if !draftPhotos.isEmpty {
                draftPhotoStrip
            }
            if !(store.uploads.attachments[conversationID] ?? []).isEmpty {
                ScrollView(.horizontal, showsIndicators: false) { HStack { ForEach(store.uploads.attachments[conversationID] ?? []) { item in
                    HStack {
                        if item.isRenderableRasterImage { ProtectedImageView(client: store.client, source: item.url, label: item.file_name ?? L("待发图片", "Image to send"), contentType: item.content_type).frame(width: 64, height: 64) }
                        else if item.isPlayableVideo { Image(systemName: "film"); Text(item.file_name ?? L("视频", "Video")).lineLimit(1) }
                        else { Image(systemName: "paperclip"); Text(item.file_name ?? L("附件", "Attachment")).lineLimit(1) }
                        Button { store.uploads.attachments[conversationID]?.removeAll { $0.id == item.id } } label: {
                            Image(systemName: "xmark.circle.fill")
                                .frame(width: 32, height: 32)
                                .contentShape(Rectangle())
                        }.accessibilityLabel(L("移除附件", "Remove attachment"))
                    }.font(.caption).padding(8).background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 12))
                } } }
            }
            if !uploads.isEmpty {
                fileUploadStrip
            }
            if let completion,
               completion.kind == .mention || !commandChoices(completion).isEmpty || hasActiveAgent {
                completionPanel(completion)
            }
            VoiceDraftStatus(voice: voice, draft: draft.wrappedValue)
            let hasSendable = !draft.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                || !draftPhotos.isEmpty
                || !(store.uploads.attachments[conversationID] ?? []).isEmpty
            let voiceEnabled = true
            if voice.isLocked {
                VoiceLockedBar(voice: voice, client: store.client)
            } else {
                HStack(alignment: .bottom, spacing: 8) {
                    Menu {
                        Button(L("照片与视频", "Photos & Videos"), systemImage: "photo.on.rectangle.angled") {
                            pickingPhoto = true
                        }
                        Button(L("文件", "Files"), systemImage: "doc") { importing = true }
                    } label: { Image(systemName: uploading ? "hourglass" : "plus.circle").font(.title2).padding(.vertical, 7) }
                        .disabled(uploading).accessibilityLabel(L("添加附件", "Add attachment"))
                        .opacity(voice.isHolding ? 0 : 1)
                        .allowsHitTesting(!voice.isHolding)
                    Button {
                        showEmojiPicker = true
                    } label: {
                        Image(systemName: "face.smiling")
                            .font(.title2)
                            .padding(.vertical, 7)
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(NanoTheme.muted)
                    .accessibilityLabel(L("表情与贴纸", "Emoji & Stickers"))
                    .accessibilityIdentifier("composer.emoji.button")
                    .opacity(voice.isHolding ? 0 : 1)
                    .allowsHitTesting(!voice.isHolding)
                    HStack(alignment: .bottom, spacing: 2) {
                        ComposerTextView(
                            text: draft,
                            taskLinks: draftTaskLinks,
                            emojis: draftEmojis,
                            selection: $selection,
                            editing: $editing,
                            composing: $composing,
                            focusRequest: focusRequest,
                            enabled: !voice.isRecording,
                            pastedImage: { image in addDraftImage(image) },
                            onUpdateRichDraft: { text, links, emojis in
                                store.setDraft(conversationID, text, taskLinks: links, emojis: emojis)
                            },
                            onOpenTaskLink: { url in openURL(url) }
                        )
                            .fixedSize(horizontal: false, vertical: true)
                            .overlay(alignment: .topLeading) {
                                if draft.wrappedValue.isEmpty {
                                    Text(conversation?.type == "group" ? L("消息，@ 提及成员", "Message, @ to mention") : L("输入消息…", "Message…"))
                                        .foregroundStyle(NanoTheme.muted).padding(.leading, 5).padding(.top, 9).allowsHitTesting(false)
                                }
                            }
                            .opacity(voice.isHolding ? 0 : 1)
                            .allowsHitTesting(!voice.isHolding)
                        if hasSendable {
                            VoiceDraftButton(voice: voice, client: store.client, enabled: voiceEnabled, compact: true,
                                             hasDraftPreview: !(store.composer.drafts[conversationID] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                                .padding(.bottom, 2)
                        }
                    }
                    .padding(.leading, 10)
                    .padding(.trailing, hasSendable ? 4 : 10)
                    .background(voice.isHolding ? Color.clear : NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 18))
                    .overlay(RoundedRectangle(cornerRadius: 18).stroke(voice.isHolding ? Color.clear : NanoTheme.border))
                    .zIndex(hasSendable && voice.isHolding ? 20 : 0)
                    if hasSendable {
                        Button {
                            voice.clearNotice()
                            if store.enqueueSend(conversationID) != nil {
                                onDidEnqueueSend()
                            }
                        } label: {
                            Image(systemName: "arrow.up.circle.fill")
                                .font(.system(size: 34))
                                .frame(width: 40, height: 40)
                        }
                        .disabled(voice.busy || !uploads.isEmpty)
                        .accessibilityLabel(L("发送", "Send"))
                        .opacity(voice.isHolding ? 0 : 1)
                        .allowsHitTesting(!voice.isHolding)
                    } else {
                        VoiceDraftButton(voice: voice, client: store.client, enabled: voiceEnabled, compact: false)
                    }
                }
                .background {
                    if voice.isHolding {
                        VoiceHoldingBar(voice: voice, trailingClearance: hasSendable ? 114 : 74)
                    }
                }
            }
        }
        .voiceDraftLifecycle(voice, draft: draft,
                             enabled: true,
                             composing: composing, scopeID: conversationID)
        .padding(.horizontal, 16).padding(.vertical, 10).background(NanoTheme.surface)
        .overlay(alignment: .top) { Rectangle().fill(NanoTheme.border).frame(height: 0.5) }
        .onChange(of: pickedPhotos) { _, selected in
            guard !selected.isEmpty else { return }
            Task { await addPickedMedia(selected) }
        }
        .onChange(of: draft.wrappedValue) { _, _ in dismissedCompletion = false }
        .onChange(of: externalCommand, initial: true) { _, _ in
            guard let command = ComposerExternalCommand.consume(&externalCommand, lastAppliedID: &lastAppliedCommandID) else { return }
            applyExternalCommand(command)
        }
        .photosPicker(isPresented: $pickingPhoto, selection: $pickedPhotos, maxSelectionCount: Self.maxDraftPhotos, matching: .any(of: [.images, .videos]))
        .sheet(isPresented: $showEmojiPicker) {
            EmojiPickerSheet(
                userID: store.user.id,
                onSelectInlineEmoji: { emoji, token in
                    insertInlineEmoji(emojiID: emoji.id, token: token)
                },
                onSelectSticker: { sticker in
                    voice.clearNotice()
                    if store.enqueueStickerSend(conversationID, sticker: sticker) != nil {
                        onDidEnqueueSend()
                    }
                }
            )
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            Task { await uploadFiles(result) }
        }
        .onChange(of: pickingPhoto || showEmojiPicker || importing || previewDraftImage != nil, initial: true) { _, occluded in
            isOccluding = occluded
        }
        .onDisappear {
            isOccluding = false
        }
    }

    private func applyExternalCommand(_ command: ComposerExternalCommand) {
        switch command.kind {
        case .appendMention(let actor):
            appendMention(actor)
        case .focusCurrentSelection:
            focusRequest = ComposerFocusRequest(selection: selection)
        case .focusEnd:
            let end = ((store.composer.drafts[conversationID] ?? "") as NSString).length
            selection = NSRange(location: end, length: 0)
            focusRequest = ComposerFocusRequest(selection: selection)
        case .focusOffset(let offset):
            selection = NSRange(location: offset, length: 0)
            focusRequest = ComposerFocusRequest(selection: selection)
        }
    }

    private func contactForMention(_ actor: ActorRef) -> Contact? {
        if actor.type == "agent" {
            return store.directory.agentContacts[actor.id]
                ?? mentionDirectory.items.first { $0.kind == "agent" && $0.agent_id == actor.id }
        }
        let uid = actor.user_id ?? actor.id
        return mentionDirectory.items.first { $0.kind == "human" && $0.user_id == uid }
    }

    private func appendMention(_ actor: ActorRef) {
        let current = draft.wrappedValue
        let existingLinks = store.composer.draftTaskLinks[conversationID] ?? []
        let separator = current.isEmpty || current.last?.isWhitespace == true ? "" : " "
        let text = current + separator + ChatText.mention(actor, participants: conversation?.participants ?? []) + " "
        store.setDraft(conversationID, text, taskLinks: existingLinks)
        selection = NSRange(location: (text as NSString).length, length: 0)
        focusRequest = ComposerFocusRequest(selection: selection)
    }

    @ViewBuilder
    private var draftPhotoStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 12) {
                ForEach(draftPhotos) { item in
                    draftPhotoTile(item)
                }
            }
            .padding(.top, 8)
            .padding(.trailing, 8)
        }
        .accessibilityIdentifier("composer.draftPhotoStrip")
        .fullScreenCover(isPresented: Binding(get: { previewDraftImage != nil }, set: { if !$0 { previewDraftImage = nil } })) {
            if let previewDraftImage {
                ImagePreview(image: previewDraftImage)
            }
        }
    }

    @ViewBuilder
    private func draftPhotoTile(_ item: DraftPhoto) -> some View {
        if let uiImage = store.uploads.localMediaImages.image(for: "draft://\(item.id.uuidString)") ?? UIImage(data: item.data) {
            ZStack(alignment: .topTrailing) {
                Button { previewDraftImage = uiImage } label: {
                    Image(uiImage: uiImage)
                        .resizable()
                        .scaledToFill()
                        .frame(width: 68, height: 68)
                        .clipShape(RoundedRectangle(cornerRadius: 12))
                        .overlay {
                            RoundedRectangle(cornerRadius: 12)
                                .strokeBorder(NanoTheme.border, lineWidth: 0.5)
                        }
                }
                .buttonStyle(.plain)
                .accessibilityLabel(L("预览待发图片", "Preview photo"))
                .accessibilityIdentifier("composer.draftPhoto.preview")

                Button { store.media.removeDraftPhoto(conversationID, photoID: item.id) } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 10, weight: .bold))
                        .foregroundStyle(.white)
                        .frame(width: 22, height: 22)
                        .background(Color.black.opacity(0.75), in: Circle())
                        .overlay { Circle().strokeBorder(NanoTheme.surface, lineWidth: 1.5) }
                        .frame(width: 28, height: 28)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .offset(x: 8, y: -8)
                .accessibilityLabel(L("移除图片", "Remove photo"))
                .accessibilityIdentifier("composer.draftPhoto.remove")
            }
            .frame(width: 68, height: 68)
        }
    }

    @ViewBuilder
    private var fileUploadStrip: some View {
        let uploadRows = VStack(alignment: .leading, spacing: 8) {
            ForEach(uploads) { item in
                fileUploadRow(item)
            }
        }
        ViewThatFits(in: .vertical) {
            uploadRows
            ScrollView { uploadRows }.frame(maxHeight: 140)
        }
        let trimmedDraft = draft.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines)
        if !uploading && !voice.busy && !trimmedDraft.isEmpty && uploads.contains(where: { $0.error != nil }) {
            Button(L("仅发送文字，保留附件", "Send text only; keep attachments")) {
                voice.clearNotice()
                if store.enqueueSend(conversationID, textOnly: true) != nil {
                    onDidEnqueueSend()
                }
            }.buttonStyle(.crewdenOutline)
        }
    }

    private func fileUploadRow(_ item: AttachmentUpload) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Image(systemName: ChatAttachment.canonicalVideoMime(fileName: item.fileName, contentType: item.contentType) != nil ? "film" : "doc")
                    .foregroundStyle(NanoTheme.muted)
                Text(item.fileName).lineLimit(1)
                Spacer()
                if item.uploading { ProgressView() }
                else {
                    Button(L("移除", "Remove")) { store.media.removeUpload(conversationID, uploadID: item.id) }
                        .buttonStyle(.crewdenChip)
                    if item.retryable {
                        TimelineView(.periodic(from: .now, by: 1)) { context in
                            let seconds = max(0, Int(ceil((item.retryAt ?? .distantPast).timeIntervalSince(context.date))))
                            Button(seconds > 0 ? L("等待 \(seconds) 秒", "Wait \(seconds)s") : L("重试", "Retry")) {
                                Task { await store.media.retryUpload(conversationID, uploadID: item.id) }
                            }
                            .buttonStyle(.crewdenChipAccent)
                            .disabled(seconds > 0)
                        }
                    }
                }
            }
            if let error = item.error { Text(error).foregroundStyle(.red) }
        }
        .font(.caption)
        .padding(8)
        .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 8))
    }

    private var hasActiveAgent: Bool {
        (conversation?.participants ?? []).contains { $0.type == "agent" && $0.is_deleted != true }
    }

    private var completion: ChatText.Completion? {
        guard editing, !composing, !dismissedCompletion else { return nil }
        return ChatText.completion(
            draft.wrappedValue,
            selection: selection,
            mentions: conversation?.type == "group",
            participants: conversation?.participants ?? [],
            taskLinks: store.composer.draftTaskLinks[conversationID] ?? []
        )
    }

    private func commandChoices(_ completion: ChatText.Completion) -> [ChatText.CommandChoice] {
        ChatText.filterCommandChoices(
            commands,
            participants: conversation?.participants ?? [],
            isGroup: conversation?.type == "group",
            completion: completion
        )
    }

    private func selectCompletion(_ completion: ChatText.Completion, value: String) {
        let previous = draft.wrappedValue
        let existingLinks = store.composer.draftTaskLinks[conversationID] ?? []
        let existingEmojis = store.composer.draftEmojis[conversationID] ?? []
        let result = ChatText.replacing(previous, completion: completion, with: value)
        let insertedLen = (result.text as NSString).length - (previous as NSString).length + completion.range.length
        let replacement = (result.text as NSString).substring(with: NSRange(location: completion.range.location, length: max(0, insertedLen)))
        let shiftedLinks = ComposerTaskLink.shift(
            existingLinks,
            in: previous,
            replacing: completion.range,
            with: replacement,
            nextText: result.text
        )
        let shiftedEmojis = ComposerInlineEmoji.shift(
            existingEmojis,
            in: previous,
            replacing: completion.range,
            with: replacement,
            nextText: result.text,
            nextTaskLinks: shiftedLinks
        )
        store.setDraft(conversationID, result.text, taskLinks: shiftedLinks, emojis: shiftedEmojis)
        selection = result.selection
        focusRequest = ComposerFocusRequest(selection: result.selection)
    }

    private func insertInlineEmoji(emojiID: String, token: String) {
        let inserted = ComposerInlineEmoji.insert(
            emojiID: emojiID,
            token: token,
            into: draft.wrappedValue,
            replacing: selection,
            taskLinks: store.composer.draftTaskLinks[conversationID] ?? [],
            emojis: store.composer.draftEmojis[conversationID] ?? []
        )
        store.setDraft(conversationID, inserted.text, taskLinks: inserted.links, emojis: inserted.emojis)
        selection = inserted.selection
        focusRequest = ComposerFocusRequest(selection: inserted.selection)
    }

    private func completionPanel(_ completion: ChatText.Completion) -> some View {
        let members = ChatText.filterMentionParticipants(
            conversation?.participants ?? [],
            selfID: store.user.id,
            query: completion.query,
            usernameFor: { contactForMention($0)?.username }
        )
        let choices = commandChoices(completion)
        let height = min(220, max(1, Double(completion.kind == .mention ? members.count : choices.count)) * (completion.kind == .mention ? mentionRowHeight : commandRowHeight))
        return VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(completion.kind == .mention ? L("提及成员", "Mention a member") : L("命令", "Commands")).font(.caption.weight(.semibold)).foregroundStyle(NanoTheme.muted)
                Spacer()
                Button { dismissedCompletion = true } label: { Image(systemName: "xmark").padding(10) }.accessibilityLabel(L("关闭候选", "Dismiss suggestions"))
            }.padding(.leading, 12)
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    if completion.kind == .mention {
                        ForEach(members, id: \.id) { actor in
                            let mentionContact = contactForMention(actor)
                            let mentionDot: AgentPresenceDot? = actor.type == "agent" ? mentionContact?.avatarDotStatus : nil
                            Button { selectCompletion(completion, value: ChatText.mention(actor, participants: conversation?.participants ?? [])) } label: {
                                HStack(spacing: 10) {
                                    AvatarView(id: .actor(actor), size: 32, presence: mentionDot)
                                    Text(actor.display_name ?? actor.id)
                                        .foregroundStyle(NanoTheme.ink)
                                        .lineLimit(1)
                                    if let badge = ChatIdentityPresentation.mentionCandidateStatusBadge(actor: actor, contact: mentionContact) {
                                        CrewdenStatusPill(text: badge.text, tone: badge.tone, dot: badge.dot)
                                            .fixedSize()
                                    }
                                    Spacer(minLength: 4)
                                    Text(ChatIdentityPresentation.mentionCandidateSubtitle(
                                        actor: actor,
                                        contact: mentionContact,
                                        user: store.user
                                    )).font(.caption).foregroundStyle(NanoTheme.muted).lineLimit(1)
                                }.padding(.horizontal, 12).padding(.vertical, 8).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                            }.buttonStyle(.plain)
                        }
                        if members.isEmpty { Text(L("没有匹配的成员", "No matching members")).font(.callout).foregroundStyle(NanoTheme.muted).padding(12) }
                    } else {
                        ForEach(choices) { choice in
                            Button { selectCompletion(completion, value: choice.insertion) } label: {
                                VStack(alignment: .leading, spacing: 4) {
                                    HStack { Text(choice.label).font(.body.weight(.medium)).foregroundStyle(NanoTheme.ink); Spacer(); Text(choice.source).font(.caption).foregroundStyle(NanoTheme.muted) }
                                    if !choice.description.isEmpty { Text(choice.description).font(.caption).foregroundStyle(NanoTheme.muted).lineLimit(2) }
                                }.padding(.horizontal, 12).padding(.vertical, 10).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                            }.buttonStyle(.plain)
                        }
                        if choices.isEmpty { Text(L("暂无匹配的命令", "No matching commands")).font(.callout).foregroundStyle(NanoTheme.muted).padding(12) }
                    }
                }
            }.frame(height: height)
        }.background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(NanoTheme.border))
    }

    private func addPickedMedia(_ selected: [PhotosPickerItem]) async {
        pickedPhotos = []
        operationError = nil
        for item in selected {
            let isVideo = item.supportedContentTypes.contains { $0.conforms(to: .movie) || $0.conforms(to: .video) }
            if isVideo {
                do {
                    guard let picked = try await item.loadTransferable(type: PickedVideoTransferable.self) else {
                        throw PickedVideoError.unreadable
                    }
                    defer { try? FileManager.default.removeItem(at: picked.tempURL.deletingLastPathComponent()) }
                    let data = try Data(contentsOf: picked.tempURL)
                    guard !Task.isCancelled else { break }
                    await upload(data, name: picked.fileName, type: picked.contentType)
                } catch {
                    operationError = error.localizedDescription
                }
                continue
            }
            guard remainingPhotoSlots > 0 else {
                operationError = L("单条消息最多选择 \(Self.maxDraftPhotos) 张图片。", "You can attach up to \(Self.maxDraftPhotos) photos per message.")
                continue
            }
            do {
                if let rawData = try await item.loadTransferable(type: Data.self) {
                    let prepared = await Task.detached(priority: .userInitiated) {
                        MediaImageDownsampler.prepareChatPhoto(from: rawData)
                    }.value
                    guard !Task.isCancelled, remainingPhotoSlots > 0 else { break }
                    if let photo = prepared {
                        operationError = nil
                        _ = store.media.addDraftPhoto(
                            conversationID,
                            data: photo.data,
                            fileName: "photo-\(UUID().uuidString.prefix(8)).\(photo.fileExtension)",
                            contentType: photo.contentType
                        )
                    }
                }
            } catch {
                operationError = error.localizedDescription
            }
        }
    }

    private func addDraftImage(_ image: UIImage) {
        guard remainingPhotoSlots > 0 else {
            operationError = L("单条消息最多选择 \(Self.maxDraftPhotos) 张图片。", "You can attach up to \(Self.maxDraftPhotos) photos per message.")
            return
        }
        operationError = nil
        Task {
            let prepared = await Task.detached(priority: .userInitiated) {
                MediaImageDownsampler.prepareChatPhoto(from: image)
            }.value
            guard !Task.isCancelled, remainingPhotoSlots > 0, let photo = prepared else { return }
            _ = store.media.addDraftPhoto(
                conversationID,
                data: photo.data,
                fileName: "photo-\(UUID().uuidString.prefix(8)).\(photo.fileExtension)",
                contentType: photo.contentType
            )
        }
    }

    private func uploadFiles(_ result: Result<[URL], Error>) async {
        do {
            for url in try result.get() {
                let access = url.startAccessingSecurityScopedResource(); defer { if access { url.stopAccessingSecurityScopedResource() } }
                let values = try? url.resourceValues(forKeys: [.contentTypeKey, .fileSizeKey])
                let type = values?.contentType?.preferredMIMEType
                    ?? ChatAttachment.canonicalVideoMime(fileName: url.lastPathComponent, contentType: nil)
                    ?? "application/octet-stream"
                if let size = values?.fileSize, size > ProtectedMediaCleanup.maxFileUploadBytes {
                    await store.media.addUpload(
                        conversationID,
                        data: nil,
                        name: url.lastPathComponent,
                        type: type,
                        error: L("文件超过 25 MB 单文件上限。", "File exceeds the 25 MB size limit.")
                    )
                    continue
                }
                do { await upload(try Data(contentsOf: url), name: url.lastPathComponent, type: type) }
                catch { await store.media.addUpload(conversationID, data: nil, name: url.lastPathComponent, type: type, error: L("无法读取此文件，请重新选择。", "This file could not be read. Please select it again.")) }
            }
        } catch { operationError = error.localizedDescription }
    }

    private func upload(_ data: Data, name: String, type: String) async {
        operationError = nil
        await store.media.addUpload(conversationID, data: data, name: name, type: type)
    }
}

private struct LatestMessagesButton: View {
    let scroll: ChatScrollCoordinator
    let locating: Bool
    var unseenCount: Int = 0
    let action: () -> Void

    var body: some View {
        if scroll.showLatest || locating || unseenCount > 0 {
            Button(action: action) {
                if unseenCount > 0 && !locating {
                    HStack(spacing: 5) {
                        Image(systemName: "arrow.down")
                            .font(.caption.bold())
                        Text(L("\(unseenCount) 条新消息", unseenCount == 1 ? "1 new message" : "\(unseenCount) new messages"))
                            .font(.caption.weight(.semibold))
                    }
                    .foregroundStyle(NanoTheme.accent)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 9)
                    .background(.regularMaterial, in: Capsule())
                    .overlay { Capsule().strokeBorder(NanoTheme.accent.opacity(0.35), lineWidth: 0.8) }
                    .shadow(color: .black.opacity(0.12), radius: 6, y: 2)
                } else {
                    Image(systemName: "arrow.down").padding(12).background(.regularMaterial, in: Circle())
                }
            }
            .padding()
            .accessibilityLabel(unseenCount > 0 && !locating
                ? L("\(unseenCount) 条新消息", unseenCount == 1 ? "1 new message" : "\(unseenCount) new messages")
                : L("最新消息", "Latest messages"))
            .accessibilityIdentifier("conversation.latest")
        }
    }
}

struct ComposerFocusRequest {
    let id = UUID()
    let selection: NSRange
}

struct ComposerTextView: UIViewRepresentable {
    @Binding var text: String
    @Binding var taskLinks: [DraftTaskLink]
    var emojis: Binding<[DraftEmoji]> = .constant([])
    @Binding var selection: NSRange
    @Binding var editing: Bool
    @Binding var composing: Bool
    var focusRequest: ComposerFocusRequest? = nil
    let enabled: Bool
    var accessibilityName = L("消息", "Message")
    var pastedImage: ((UIImage) -> Void)? = nil
    var onUpdateDraft: ((String, [DraftTaskLink]) -> Void)? = nil
    var onUpdateRichDraft: ((String, [DraftTaskLink], [DraftEmoji]) -> Void)? = nil
    var onOpenTaskLink: ((URL) -> Void)? = nil

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> PasteTextView {
        let view = PasteTextView()
        view.delegate = context.coordinator
        view.font = .preferredFont(forTextStyle: .body)
        view.adjustsFontForContentSizeCategory = true
        view.backgroundColor = .clear
        view.textColor = UIColor(named: "Ink") ?? .label
        view.textContainerInset = UIEdgeInsets(top: 9, left: 0, bottom: 9, right: 0)
        view.accessibilityLabel = accessibilityName
        view.imagePasted = pastedImage
        view.onOpenTaskLink = onOpenTaskLink
        view.onPasteHydratedText = { [weak coordinator = context.coordinator, weak view] pasted in
            guard let coordinator, let view else { return false }
            return coordinator.handleHydratedPaste(in: view, pastedText: pasted)
        }
        context.coordinator.syncFromSwiftUI(view, text: text, links: taskLinks, emojis: emojis.wrappedValue, force: true)
        return view
    }

    func updateUIView(_ view: PasteTextView, context: Context) {
        context.coordinator.parent = self
        view.isEditable = enabled
        view.imagePasted = pastedImage
        view.onOpenTaskLink = onOpenTaskLink
        view.onPasteHydratedText = { [weak coordinator = context.coordinator, weak view] pasted in
            guard let coordinator, let view else { return false }
            return coordinator.handleHydratedPaste(in: view, pastedText: pasted)
        }
        if view.markedTextRange == nil {
            context.coordinator.syncFromSwiftUI(view, text: text, links: taskLinks, emojis: emojis.wrappedValue, force: false)
        }
        if let request = focusRequest, context.coordinator.lastFocusRequest != request.id {
            context.coordinator.lastFocusRequest = request.id
            let totalLen = (view.text as NSString).length
            let clampedLoc = max(0, min(request.selection.location, totalLen))
            let clampedLen = max(0, min(request.selection.length, totalLen - clampedLoc))
            view.selectedRange = NSRange(location: clampedLoc, length: clampedLen)
            view.becomeFirstResponder()
            if view.isFirstResponder && !editing {
                Task { @MainActor in editing = true }
            }
        }
    }

    static func dismantleUIView(_ uiView: PasteTextView, coordinator: Coordinator) {
        coordinator.parent.editing = false
        coordinator.parent.composing = false
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: PasteTextView, context: Context) -> CGSize? {
        guard let width = proposal.width else { return nil }
        let height = min(130, max(40, uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height))
        return CGSize(width: width, height: height)
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: ComposerTextView
        var updating = false
        var lastFocusRequest: UUID?
        var lastSettledText = ""
        var lastSettledLinks: [DraftTaskLink] = []
        var lastSettledEmojis: [DraftEmoji] = []
        var lastRenderedText = ""
        var lastRenderedLinks: [DraftTaskLink] = []
        var lastRenderedEmojis: [DraftEmoji] = []

        init(_ parent: ComposerTextView) { self.parent = parent }

        private func bodyFont() -> UIFont { .preferredFont(forTextStyle: .body) }
        private func inkColor() -> UIColor { UIColor(named: "Ink") ?? .label }
        private func accentColor() -> UIColor { UIColor(named: "Accent") ?? .tintColor }

        private func resetTypingAttributes(_ textView: UITextView) {
            textView.typingAttributes = [
                .font: bodyFont(),
                .foregroundColor: inkColor(),
            ]
        }

        private func commitDraft(_ nextText: String, _ nextLinks: [DraftTaskLink], _ nextEmojis: [DraftEmoji]) {
            if let onUpdateRichDraft = parent.onUpdateRichDraft {
                onUpdateRichDraft(nextText, nextLinks, nextEmojis)
            } else if let onUpdateDraft = parent.onUpdateDraft {
                parent.emojis.wrappedValue = nextEmojis
                onUpdateDraft(nextText, nextLinks)
            } else {
                parent.taskLinks = nextLinks
                parent.emojis.wrappedValue = nextEmojis
                parent.text = nextText
            }
        }

        func syncFromSwiftUI(_ view: PasteTextView, text: String, links: [DraftTaskLink], emojis: [DraftEmoji] = [], force: Bool) {
            let resolved = ComposerTaskLink.resolve(text, links: links)
            let resolvedEmojis = ComposerInlineEmoji.resolve(text, emojis: emojis, taskLinks: resolved)
            guard force || lastRenderedText != text || lastRenderedLinks != resolved || lastRenderedEmojis != resolvedEmojis || view.text != text else {
                return
            }
            let savedSelection = view.selectedRange
            let isFirstResponder = view.isFirstResponder
            let targetSelection: NSRange
            let nextLen = (text as NSString).length
            if isFirstResponder {
                let loc = max(0, min(savedSelection.location, nextLen))
                let len = max(0, min(savedSelection.length, nextLen - loc))
                targetSelection = NSRange(location: loc, length: len)
            } else {
                targetSelection = NSRange(location: nextLen, length: 0)
            }
            applyStyledText(to: view, text: text, links: resolved, emojis: resolvedEmojis, selection: targetSelection)
            lastSettledText = text
            lastSettledLinks = resolved
            lastSettledEmojis = resolvedEmojis
        }

        private func applyStyledText(
            to view: PasteTextView,
            text: String,
            links: [DraftTaskLink],
            emojis: [DraftEmoji],
            selection: NSRange
        ) {
            updating = true
            let font = bodyFont()
            let ink = inkColor()
            let accent = accentColor()
            if links.isEmpty && emojis.isEmpty {
                view.text = text
                view.font = font
                view.textColor = ink
            } else {
                let base = ComposerTaskLink.attributedString(
                    for: text,
                    links: links,
                    font: font,
                    inkColor: ink,
                    linkColor: accent
                )
                let mutable = NSMutableAttributedString(attributedString: base)
                ComposerInlineEmoji.applyAttachments(to: mutable, text: text, emojis: emojis, taskLinks: links, font: font)
                view.attributedText = mutable
            }
            let totalLen = (text as NSString).length
            let clampedLoc = max(0, min(selection.location, totalLen))
            let clampedLen = max(0, min(selection.length, totalLen - clampedLoc))
            view.selectedRange = NSRange(location: clampedLoc, length: clampedLen)
            resetTypingAttributes(view)
            view.currentTaskLinks = links
            view.currentDraftEmojis = emojis
            view.refreshTaskAccessibilityActions()
            view.refreshTaskTagPillLayers()
            lastRenderedText = text
            lastRenderedLinks = links
            lastRenderedEmojis = emojis
            updating = false
        }

        func handleHydratedPaste(in view: PasteTextView, pastedText: String) -> Bool {
            let hydrated = ComposerInlineEmoji.hydrate(text: pastedText)
            guard !hydrated.emojis.isEmpty else { return false }
            let currentText = view.text ?? ""
            let ns = currentText as NSString
            let sel = view.selectedRange
            let loc = max(0, min(sel.location, ns.length))
            let len = max(0, min(sel.length, ns.length - loc))
            let replaceRange = NSRange(location: loc, length: len)
            let nextText = ns.replacingCharacters(in: replaceRange, with: hydrated.text)
            let nextLinks = ComposerTaskLink.shift(
                lastSettledLinks,
                in: currentText,
                replacing: replaceRange,
                with: hydrated.text,
                nextText: nextText
            )
            let shiftedExisting = ComposerInlineEmoji.shift(
                lastSettledEmojis,
                in: currentText,
                replacing: replaceRange,
                with: hydrated.text,
                nextText: nextText,
                nextTaskLinks: nextLinks
            )
            let insertedEmojis = hydrated.emojis.map { DraftEmoji(id: $0.id, token: $0.token, start: $0.start + loc) }
            let nextEmojis = ComposerInlineEmoji.resolve(nextText, emojis: shiftedExisting + insertedEmojis, taskLinks: nextLinks)
            let nextSel = NSRange(location: loc + (hydrated.text as NSString).length, length: 0)
            lastSettledText = nextText
            lastSettledLinks = nextLinks
            lastSettledEmojis = nextEmojis
            applyStyledText(to: view, text: nextText, links: nextLinks, emojis: nextEmojis, selection: nextSel)
            commitDraft(nextText, nextLinks, nextEmojis)
            parent.selection = nextSel
            parent.composing = false
            return true
        }

        func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText replacement: String) -> Bool {
            guard !updating,
                  textView.markedTextRange == nil,
                  replacement.isEmpty,
                  range.length > 0,
                  let pasteView = textView as? PasteTextView
            else {
                return true
            }
            let currentText = textView.text ?? ""
            if !lastSettledLinks.isEmpty,
               let deleted = ComposerTaskLink.tryAtomicDelete(
                   in: currentText,
                   links: lastSettledLinks,
                   range: range
               ) {
                let removedLen = (currentText as NSString).length - (deleted.text as NSString).length
                let removedRange = NSRange(location: deleted.selection.location, length: max(0, removedLen))
                let nextEmojis = ComposerInlineEmoji.shift(
                    lastSettledEmojis,
                    in: currentText,
                    replacing: removedRange,
                    with: "",
                    nextText: deleted.text,
                    nextTaskLinks: deleted.links
                )
                lastSettledText = deleted.text
                lastSettledLinks = deleted.links
                lastSettledEmojis = nextEmojis
                applyStyledText(to: pasteView, text: deleted.text, links: deleted.links, emojis: nextEmojis, selection: deleted.selection)
                commitDraft(deleted.text, deleted.links, nextEmojis)
                parent.selection = deleted.selection
                parent.composing = false
                return false
            }
            if let emojiRange = DefaultEmojiCatalog.shared.findAtomicEmojiRangeBeforeCaret(in: currentText, deleteRange: range) {
                let ns = currentText as NSString
                let nextText = ns.replacingCharacters(in: emojiRange, with: "")
                let nextLinks = ComposerTaskLink.shift(
                    lastSettledLinks,
                    in: currentText,
                    replacing: emojiRange,
                    with: "",
                    nextText: nextText
                )
                let nextEmojis = ComposerInlineEmoji.shift(
                    lastSettledEmojis,
                    in: currentText,
                    replacing: emojiRange,
                    with: "",
                    nextText: nextText,
                    nextTaskLinks: nextLinks
                )
                let nextSelection = NSRange(location: emojiRange.location, length: 0)
                lastSettledText = nextText
                lastSettledLinks = nextLinks
                lastSettledEmojis = nextEmojis
                if !nextLinks.isEmpty || !lastRenderedLinks.isEmpty || !nextEmojis.isEmpty || !lastRenderedEmojis.isEmpty {
                    applyStyledText(to: pasteView, text: nextText, links: nextLinks, emojis: nextEmojis, selection: nextSelection)
                } else {
                    updating = true
                    pasteView.text = nextText
                    pasteView.selectedRange = nextSelection
                    updating = false
                    lastRenderedText = nextText
                    lastRenderedLinks = []
                    lastRenderedEmojis = []
                    resetTypingAttributes(pasteView)
                }
                commitDraft(nextText, nextLinks, nextEmojis)
                parent.selection = nextSelection
                parent.composing = false
                return false
            }
            return true
        }

        func textViewDidChange(_ textView: UITextView) {
            guard !updating else { return }
            if textView.markedTextRange != nil {
                updateSelection(textView)
                return
            }
            let nextText = textView.text ?? ""
            let nextCursor = NSMaxRange(textView.selectedRange)
            let nextLinks = ComposerTaskLink.reconcile(
                previousText: lastSettledText,
                nextText: nextText,
                links: lastSettledLinks,
                nextCursor: nextCursor
            )
            let nextEmojis = ComposerInlineEmoji.reconcile(
                previousText: lastSettledText,
                nextText: nextText,
                emojis: lastSettledEmojis,
                nextCursor: nextCursor,
                nextTaskLinks: nextLinks
            )
            let hadRich = !lastRenderedLinks.isEmpty || !nextLinks.isEmpty || !lastRenderedEmojis.isEmpty || !nextEmojis.isEmpty
            lastSettledText = nextText
            lastSettledLinks = nextLinks
            lastSettledEmojis = nextEmojis
            if hadRich, let pasteView = textView as? PasteTextView {
                applyStyledText(to: pasteView, text: nextText, links: nextLinks, emojis: nextEmojis, selection: textView.selectedRange)
            } else {
                lastRenderedText = nextText
                lastRenderedLinks = nextLinks
                lastRenderedEmojis = nextEmojis
                if let pasteView = textView as? PasteTextView {
                    pasteView.currentTaskLinks = nextLinks
                    pasteView.currentDraftEmojis = nextEmojis
                    pasteView.refreshTaskAccessibilityActions()
                    pasteView.refreshTaskTagPillLayers()
                }
                resetTypingAttributes(textView)
            }
            commitDraft(nextText, nextLinks, nextEmojis)
            updateSelection(textView)
        }

        func textViewDidChangeSelection(_ textView: UITextView) {
            guard !updating else { return }
            if textView.markedTextRange == nil,
               textView.selectedRange.length == 0,
               !lastSettledLinks.isEmpty {
                let loc = textView.selectedRange.location
                if let inside = lastSettledLinks.first(where: { loc > $0.start && loc < $0.end }) {
                    let snapped = (loc - inside.start) < (inside.end - loc) ? inside.start : inside.end
                    updating = true
                    textView.selectedRange = NSRange(location: snapped, length: 0)
                    updating = false
                }
            }
            if textView.markedTextRange == nil {
                resetTypingAttributes(textView)
            }
            updateSelection(textView)
        }

        func textViewDidBeginEditing(_ textView: UITextView) {
            if !updating {
                parent.editing = true
                if textView.markedTextRange == nil { resetTypingAttributes(textView) }
                updateSelection(textView)
            }
        }

        func textViewDidEndEditing(_ textView: UITextView) {
            if !updating {
                parent.editing = false
                parent.composing = false
            }
        }

        private func updateSelection(_ textView: UITextView) {
            parent.selection = textView.selectedRange
            parent.composing = textView.markedTextRange != nil
        }
    }

    final class PasteTextView: UITextView {
        /// Isolated delegate so `PasteTextView` never overrides `UIScrollView`/`UITextView`'s internal Obj-C delegate hooks.
        private final class TaskLinkTapGate: NSObject, UIGestureRecognizerDelegate {
            weak var textView: PasteTextView?

            func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
                guard let textView, textView.isEditable, textView.onOpenTaskLink != nil else { return false }
                return textView.taskLink(at: touch.location(in: textView)) != nil
            }
        }

        var imagePasted: ((UIImage) -> Void)?
        var onOpenTaskLink: ((URL) -> Void)?
        var onPasteHydratedText: ((String) -> Bool)?
        var currentTaskLinks: [DraftTaskLink] = []
        var currentDraftEmojis: [DraftEmoji] = []
        private var taskTagPillLayers: [CAShapeLayer] = []
        private let tapGate = TaskLinkTapGate()
        private lazy var taskLinkTapGesture: UITapGestureRecognizer = {
            let tap = UITapGestureRecognizer(target: self, action: #selector(handleTaskLinkTap(_:)))
            tap.cancelsTouchesInView = true
            tapGate.textView = self
            tap.delegate = tapGate
            return tap
        }()

        override init(frame: CGRect, textContainer: NSTextContainer?) {
            super.init(frame: frame, textContainer: textContainer)
            addGestureRecognizer(taskLinkTapGesture)
            registerStyleRefresh()
        }

        required init?(coder: NSCoder) {
            super.init(coder: coder)
            addGestureRecognizer(taskLinkTapGesture)
            registerStyleRefresh()
        }

        private func registerStyleRefresh() {
            registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: PasteTextView, _) in
                view.refreshTaskTagPillLayers()
            }
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            refreshTaskTagPillLayers()
        }

        func refreshTaskTagPillLayers() {
            taskTagPillLayers.forEach { $0.removeFromSuperlayer() }
            taskTagPillLayers.removeAll()
            guard !currentTaskLinks.isEmpty else { return }
            let resolved = ComposerTaskLink.resolve(text ?? "", links: currentTaskLinks)
            guard !resolved.isEmpty else { return }
            let accent = UIColor(named: "Accent") ?? .tintColor
            let fill = accent.withAlphaComponent(0.11).cgColor
            let border = accent.withAlphaComponent(0.18).cgColor

            for link in resolved {
                guard let startPos = position(from: beginningOfDocument, offset: link.start),
                      let endPos = position(from: beginningOfDocument, offset: link.end),
                      let textRange = textRange(from: startPos, to: endPos)
                else { continue }
                for rect in selectionRects(for: textRange) where !rect.rect.isEmpty {
                    let pillRect = rect.rect.insetBy(dx: -4, dy: -1.5).intersection(bounds)
                    guard !pillRect.isNull, !pillRect.isEmpty else { continue }
                    let shape = CAShapeLayer()
                    shape.path = UIBezierPath(roundedRect: pillRect, cornerRadius: 6).cgPath
                    shape.fillColor = fill
                    shape.strokeColor = border
                    shape.lineWidth = 0.75
                    layer.insertSublayer(shape, at: 0)
                    taskTagPillLayers.append(shape)
                }
            }
        }

        func refreshTaskAccessibilityActions() {
            if currentTaskLinks.isEmpty {
                accessibilityCustomActions = nil
            } else {
                accessibilityCustomActions = currentTaskLinks.map { link in
                    UIAccessibilityCustomAction(name: L("打开任务：\(link.title)", "Open task: \(link.title)")) { [weak self] _ in
                        self?.resignFirstResponder()
                        self?.onOpenTaskLink?(link.url)
                        return true
                    }
                }
            }
        }

        func taskLink(at point: CGPoint) -> DraftTaskLink? {
            guard !currentTaskLinks.isEmpty, bounds.contains(point) else { return nil }
            let resolved = ComposerTaskLink.resolve(text ?? "", links: currentTaskLinks)
            for link in resolved {
                guard let startPos = position(from: beginningOfDocument, offset: link.start),
                      let endPos = position(from: beginningOfDocument, offset: link.end),
                      let textRange = textRange(from: startPos, to: endPos)
                else { continue }
                for rect in selectionRects(for: textRange) {
                    let hitRect = rect.rect.insetBy(dx: -2, dy: -2).intersection(bounds)
                    if !hitRect.isNull, !hitRect.isEmpty, hitRect.contains(point) {
                        return link
                    }
                }
            }
            return nil
        }

        @objc private func handleTaskLinkTap(_ recognizer: UITapGestureRecognizer) {
            guard recognizer.state == .ended,
                  let link = taskLink(at: recognizer.location(in: self))
            else { return }
            resignFirstResponder()
            onOpenTaskLink?(link.url)
        }

        override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
            if imagePasted != nil, action == #selector(paste(_:)), UIPasteboard.general.hasImages { return isEditable }
            return super.canPerformAction(action, withSender: sender)
        }

        override func copy(_ sender: Any?) {
            if let serialized = ComposerInlineEmoji.selectionClipboardText(
                in: text ?? "",
                range: selectedRange,
                emojis: currentDraftEmojis,
                taskLinks: currentTaskLinks
            ) {
                UIPasteboard.general.string = serialized
                return
            }
            super.copy(sender)
        }

        override func cut(_ sender: Any?) {
            if let serialized = ComposerInlineEmoji.selectionClipboardText(
                in: text ?? "",
                range: selectedRange,
                emojis: currentDraftEmojis,
                taskLinks: currentTaskLinks
            ) {
                UIPasteboard.general.string = serialized
                if let textRange = selectedTextRange {
                    replace(textRange, withText: "")
                }
                return
            }
            super.cut(sender)
        }

        override func paste(_ sender: Any?) {
            if isEditable, let imagePasted, let image = UIPasteboard.general.image {
                imagePasted(image)
            } else if isEditable, let pasted = UIPasteboard.general.string,
                      onPasteHydratedText?(pasted) == true {
                return
            } else {
                super.paste(sender)
            }
        }
    }
}
