import SwiftUI
import PhotosUI
import UniformTypeIdentifiers

struct TopicEntryButton: View {
    let summary: ThreadSummary
    let trailing: Bool
    var participants: [ActorRef] = []
    let open: () -> Void

    private var unreadCount: Int { max(0, summary.unread_count ?? 0) }

    var body: some View {
        Button(action: open) {
            VStack(alignment: trailing ? .trailing : .leading, spacing: 3) {
                if let title = summary.title, !title.isEmpty,
                   summary.title_source == "manual" || summary.title_source == "auto" {
                    Text(title)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(NanoTheme.ink)
                        .lineLimit(1)
                        .accessibilityIdentifier("thread.entryTitle")
                }
                HStack(spacing: 6) {
                    HStack(spacing: -5) {
                        ForEach((summary.participants ?? []).prefix(3), id: \.id) { person in
                            AvatarView(id: .threadParticipant(person), size: 18)
                        }
                    }.accessibilityHidden(true)
                    if unreadCount > 0 {
                        HStack(spacing: 5) {
                            Circle()
                                .fill(NanoTheme.accent)
                                .frame(width: 6, height: 6)
                                .accessibilityHidden(true)
                            Text(L(
                                "\(summary.reply_count) 条回复 · \(unreadCount) 条新回复",
                                "\(summary.reply_count) \(summary.reply_count == 1 ? "reply" : "replies") · \(unreadCount) new"
                            ))
                            .font(.caption.weight(.bold))
                            .foregroundStyle(NanoTheme.accent)
                            .fixedSize()
                        }
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(NanoTheme.accent.opacity(0.14), in: Capsule())
                    } else {
                        Text(L("\(summary.reply_count) 条回复", summary.reply_count == 1 ? "1 reply" : "\(summary.reply_count) replies"))
                            .font(.caption.weight(.semibold)).foregroundStyle(NanoTheme.accent).fixedSize()
                    }
                    if let rawPreview = summary.latest_preview, !rawPreview.isEmpty {
                        let cleaned = ChatText.plainPreview(rawPreview, participants: participants)
                        if !cleaned.isEmpty {
                            Text(cleaned).font(.caption2).foregroundStyle(NanoTheme.muted).lineLimit(1)
                        } else if let latest = summary.latest_at {
                            NanoTimestamp(value: latest)
                        }
                    } else if let latest = summary.latest_at {
                        NanoTimestamp(value: latest)
                    }
                    Image(systemName: "chevron.forward").font(.caption2).foregroundStyle(NanoTheme.muted)
                }
            }.frame(maxWidth: .infinity, alignment: trailing ? .trailing : .leading)
        }.buttonStyle(.plain)
    }
}

struct ThreadView: View {
    @Bindable var store: ChatStore
    let conversation: Conversation
    let root: ChatMessage
    let targetReply: String?
    let openChat: (String) -> Void
    @State private var work = ChatWorkNavigation()
    @State private var workContacts: [String: Contact] = [:]
    @State private var card: ChatCardTarget?
    @State private var peer: Contact?
    @State private var mentionDirectory = ContactDirectoryPages(allPages: true)
    @State private var cardPresentations = InteractiveCardPresentations()
    @State private var window = ThreadReplyWindow()
    @State private var cachedWindow: CachedThreadWindow?
    @State private var cacheChecked: Bool
    @State private var acceptedCleanup: Int
    @State private var confirmed = false
    @State private var latestLoadToken: UUID?
    @State private var pendingReconnectRefresh = false
    @State private var denied = false
    @State private var paging: Task<Void, Never>?
    @State private var pageOwner = UUID()
    private struct QuoteDestination: Equatable {
        let messageID: String
        let requestID: UUID
    }
    @State private var destination: QuoteDestination?
    @State private var prependAnchor: QuoteDestination?
    @State private var retry: Retry = .latest
    private enum Retry { case latest, earlier, quote(String) }
    private struct Tail: Equatable {
        let isLive: Bool
        let messageID: String?
    }
    private struct TailScrollSize: Equatable {
        let contentHeight: Int
        let visibleHeight: Int
    }
    private struct Load: Equatable {
        let revision: Int
        let cleanup: Int
        let checkingAccess: Bool
    }
    @Environment(\.scenePhase) private var phase
    @Environment(\.openURL) private var openURL
    @State private var isAppeared = false
    @State private var visibilityTracker = ChatVisibleReceiptTracker()
    @State private var visibleMessageIDs: Set<String> = []
    @State private var bottomVisibleMessageIDs: Set<String> = []
    @State private var unreadAnchor: ChatUnreadAnchorState
    @State private var lastWatermarkMessageID: String?
    @State private var lastRetriedUnreadEpoch: Int = 0
    @State private var unseenWhileScrolledUp = 0
    @State private var replyTracker = ThreadIncomingReplyTracker()
    @State private var jumpingToBottom = false
    @State private var isCurrentlyNearTail = false
    @State private var jumpSettleTask: Task<Void, Never>?
    @State private var unreadAnchorTarget: QuoteDestination?
    @State private var initialTailScrollToken: UUID?
    private struct ThreadAnchorEvalKey: Equatable {
        let hydrated: Bool
        let firstUnreadID: String?
        let loadedIDs: [String]
        let hasMoreOlder: Bool
        let pagingActive: Bool
        let hasExplicitTarget: Bool
    }
    private struct ThreadWatermarkTrigger: Equatable {
        let messageID: String?
        let canMark: Bool
        let retryEpoch: Int?
    }
    @State private var voice = VoiceDraft()
    @State private var composing = false
    private var draftText: String { store.composer.threadDraft(conversationID: conversation.id, rootMessageID: root.id) }
    private var draftTaskLinksValue: [DraftTaskLink] { store.composer.threadTaskLinks(conversationID: conversation.id, rootMessageID: root.id) }
    private var draftEmojisValue: [DraftEmoji] { store.composer.threadEmojis(conversationID: conversation.id, rootMessageID: root.id) }
    private var draftBinding: Binding<String> {
        Binding(
            get: { store.composer.threadDraft(conversationID: conversation.id, rootMessageID: root.id) },
            set: { store.composer.setThreadDraft(conversationID: conversation.id, rootMessageID: root.id, text: $0) }
        )
    }
    private var draftTaskLinksBinding: Binding<[DraftTaskLink]> {
        Binding(
            get: { store.composer.threadTaskLinks(conversationID: conversation.id, rootMessageID: root.id) },
            set: {
                store.composer.setThreadDraft(
                    conversationID: conversation.id,
                    rootMessageID: root.id,
                    text: store.composer.threadDraft(conversationID: conversation.id, rootMessageID: root.id),
                    taskLinks: $0,
                    emojis: store.composer.threadEmojis(conversationID: conversation.id, rootMessageID: root.id)
                )
            }
        )
    }
    private var draftEmojisBinding: Binding<[DraftEmoji]> {
        Binding(
            get: { store.composer.threadEmojis(conversationID: conversation.id, rootMessageID: root.id) },
            set: {
                store.composer.setThreadDraft(
                    conversationID: conversation.id,
                    rootMessageID: root.id,
                    text: store.composer.threadDraft(conversationID: conversation.id, rootMessageID: root.id),
                    taskLinks: store.composer.threadTaskLinks(conversationID: conversation.id, rootMessageID: root.id),
                    emojis: $0
                )
            }
        )
    }
    @State private var selection = NSRange(location: 0, length: 0)
    @State private var editing = false
    @State private var focusRequest: ComposerFocusRequest?
    @State private var commands: [ChatCommandSet] = []
    @State private var dismissedCompletion = false
    @State private var copied = false
    @State private var copiedLink = false
    @State private var forwardingMessage: ChatMessage?
    @State private var forwardedTarget: Conversation?
    @State private var highlightedID: String?
    @State private var pickedPhotos: [PhotosPickerItem] = []
    @State private var pickingPhoto = false
    @State private var showEmojiPicker = false
    @State private var importing = false
    @State private var previewDraftImage: UIImage?
    @State private var confirmReeditKey: String?
    @State private var changingFollow = false
    @State private var showingRenameAlert = false
    @State private var renameDraft = ""
    @State private var savingRename = false
    @State private var scrollToStartToken: UUID?
    @State private var followsTail: Bool
    @State private var userScrolling = false
    @State private var error: String?
    @ScaledMetric(relativeTo: .body) private var mentionRowHeight = 48.0
    @ScaledMetric(relativeTo: .body) private var commandRowHeight = 80.0
    private static let maxDraftPhotos = 9
    init(store: ChatStore, conversation: Conversation, root: ChatMessage, targetReply: String?, openChat: @escaping (String) -> Void) {
        self.store = store
        self.conversation = conversation
        self.root = root
        self.targetReply = targetReply
        self.openChat = openChat
        let initialCleanup = store.threads.threadCleanupRevision(conversation.id)
        let initialCached = store.threads.inMemoryThreadWindow(conversationID: conversation.id, rootID: root.id)
        // Always defer bottom anchor & read reporting until live thread metadata confirms whether unread exists
        // (root.thread?.unread_count can be stale or nil on deep-link / cached opens).
        let expectingUnread = (targetReply == nil)
        var anchor = ChatUnreadAnchorState()
        anchor.reset(
            scopeKey: "\(conversation.id):\(root.id)",
            expectingUnread: expectingUnread,
            hasExplicitTarget: targetReply != nil
        )
        _unreadAnchor = State(initialValue: anchor)
        _followsTail = State(initialValue: false)
        _acceptedCleanup = State(initialValue: initialCleanup)
        _cachedWindow = State(initialValue: initialCached)
        _cacheChecked = State(initialValue: initialCached != nil)
    }

    private var draftPhotos: [DraftPhoto] { store.uploads.threadDraftPhotos[threadScopeKey] ?? [] }
    private var uploadedFiles: [ChatAttachment] { store.uploads.threadUploadedFiles[threadScopeKey] ?? [] }
    private var threadUploads: [AttachmentUpload] { store.uploads.threadUploadDrafts[threadScopeKey] ?? [] }
    private var uploadingFiles: Bool { threadUploads.contains(where: \.uploading) }
    private var quote: ChatReply? {
        get { store.uploads.threadReplies[threadScopeKey] }
        nonmutating set { store.uploads.threadReplies[threadScopeKey] = newValue }
    }
    private var remainingPhotoSlots: Int { max(0, Self.maxDraftPhotos - draftPhotos.count) }
    private var liveConversation: Conversation {
        (store.inbox.inspectedConversation?.id == conversation.id ? store.inbox.inspectedConversation : store.inbox.conversations.first { $0.id == conversation.id }) ?? conversation
    }
    private var cleanup: Int { store.threads.threadCleanupRevision(conversation.id) }
    private var threadScopeKey: String { ChatStore.threadScopeKey(conversationID: conversation.id, rootMessageID: root.id) }
    private var unavailable: Bool {
        denied || store.connection.requiresSignOut || store.access.revokedChats.contains(conversation.id) || store.access.checkingAccess.contains(conversation.id)
            || store.threads.isThreadMessageDiscarded(root.id) || store.outbox.unavailableThreadRoots.contains(root.id)
    }
    private var offline: Bool {
        if case .offline = store.connection { return true }
        return false
    }
    private var isOfflineLike: Bool {
        switch store.connection {
        case .offline, .localOnly, .unavailable: return true
        default: return false
        }
    }
    private var canCompose: Bool {
        // Keep writable threads ready on Frame 0 (matching main chat) so cached/offline opens do not jump when confirmed.
        !unavailable && acceptedCleanup == cleanup
            && liveConversation.can_write != false
            && liveConversation.dissolved_at == nil
            && liveConversation.is_observer != true
            && liveConversation.is_member != false
    }
    private var isConfirmedLive: Bool {
        confirmed && window.root != nil && !unavailable && acceptedCleanup == cleanup
    }
    private var loadingLatest: Bool { latestLoadToken != nil }
    private var isOccluded: Bool {
        !isAppeared
            || work.activity != nil
            || work.destination != nil
            || work.failureDestination != nil
            || card != nil
            || forwardingMessage != nil
            || pickingPhoto
            || showEmojiPicker
            || importing
            || previewDraftImage != nil
            || confirmReeditKey != nil
            || store.activeMediaCoverCount > 0
    }
    private var canMarkThreadRead: Bool {
        phase == .active
            && !isOccluded
            && isConfirmedLive
            && !offline
            && liveConversation.is_observer != true
            && liveConversation.is_member != false
    }
    private var canFollow: Bool {
        isConfirmedLive && canCompose && !offline && conversation.type == "group"
    }
    private var canRenameTitle: Bool {
        isConfirmedLive && canCompose && !offline
    }
    private var resolvedHeaderTitle: (text: String, isDefault: Bool) {
        if let liveTitle = window.title, !liveTitle.isEmpty,
           window.titleSource == "manual" || window.titleSource == "auto" {
            return (liveTitle, false)
        }
        let timelineRoot = store.history.timelines[conversation.id]?.first(where: { $0.message?.id == root.id })?.message
        if let summaryTitle = timelineRoot?.thread?.title ?? root.thread?.title, !summaryTitle.isEmpty,
           let src = timelineRoot?.thread?.title_source ?? root.thread?.title_source,
           src == "manual" || src == "auto" {
            return (summaryTitle, false)
        }
        let fallback = ChatText.deriveRootFallbackTitle(
            root: displayRootAndSummary.message,
            participants: liveConversation.participants
        )
        if !fallback.isEmpty { return (fallback, false) }
        if let liveTitle = window.title, !liveTitle.isEmpty { return (liveTitle, false) }
        return (L("话题", "Thread"), true)
    }
    private var hasActiveAgent: Bool {
        liveConversation.participants.contains { $0.type == "agent" && $0.is_deleted != true }
    }
    private var items: [ChatMessage] {
        guard !unavailable, acceptedCleanup == cleanup else { return [] }
        return window.items.filter { !store.threads.isThreadMessageDiscarded($0.id) }
    }
    private var activeCachedWindow: CachedThreadWindow? {
        guard !unavailable, acceptedCleanup == cleanup, let cachedWindow else { return nil }
        if let cachedRoot = cachedWindow.root, store.threads.isThreadMessageDiscarded(cachedRoot.id) { return nil }
        let kept = cachedWindow.replies.filter { !store.threads.isThreadMessageDiscarded($0.id) }
        guard cachedWindow.root != nil || !kept.isEmpty else { return nil }
        return CachedThreadWindow(root: cachedWindow.root, replies: kept, replyCount: cachedWindow.replyCount)
    }
    private var hasUsableCache: Bool { activeCachedWindow != nil }
    private var displayRootAndSummary: (message: ChatMessage, interactiveSummary: CachedInteractiveCardSummary?) {
        if let liveRoot = window.root, acceptedCleanup == cleanup {
            return (liveRoot, nil)
        }
        if let cachedRoot = activeCachedWindow?.root {
            return (cachedRoot.toDisplayMessage(), cachedRoot.interactive_summary)
        }
        let fallback = store.history.timelines[conversation.id]?.first(where: { $0.message?.id == root.id })?.message ?? root
        if fallback.interactive != nil, let sanitized = CachedThreadMessage(root: fallback) {
            return (sanitized.toDisplayMessage(), sanitized.interactive_summary)
        }
        return (fallback, nil)
    }
    private var cachedSummariesByID: [String: CachedInteractiveCardSummary] {
        guard window.root == nil, let activeCachedWindow else { return [:] }
        var map: [String: CachedInteractiveCardSummary] = [:]
        for reply in activeCachedWindow.replies {
            if let summary = reply.interactive_summary {
                map[reply.id] = summary
            }
        }
        return map
    }
    private var displayReplies: [ChatMessage] {
        guard !unavailable, acceptedCleanup == cleanup else { return [] }
        if window.root != nil { return items }
        return activeCachedWindow?.replies.map { $0.toDisplayMessage() } ?? []
    }
    private var tailOptimistic: [OptimisticMessage] {
        guard !unavailable, acceptedCleanup == cleanup else { return [] }
        return store.optimisticTail(conversationID: conversation.id, threadRootID: root.id, confirmedMessages: displayReplies)
    }
    private var visibleMessages: [ChatMessage] {
        guard !unavailable, acceptedCleanup == cleanup else { return [] }
        return [displayRootAndSummary.message] + displayReplies
    }
    private func cardIdentities(in messages: [ChatMessage]) -> Set<InteractiveCardIdentity> {
        Set(messages.filter { $0.interactive?.catalog_version == "nano-iui-1" }
            .map(InteractiveCardIdentity.init))
    }
    private var shouldSuppressTopError: Bool {
        window.root == nil && hasUsableCache && !store.connection.isOnline
    }

    var body: some View {
        applyThreadLifecycle(to: threadBodyBase)
    }

    private var threadBodyBase: some View {
        ScrollViewReader { proxy in
            VStack(spacing: 0) {
                if let error, !shouldSuppressTopError {
                    VStack {
                        ErrorNotice(message: error)
                        if !unavailable {
                            Button(L("重试", "Retry")) {
                                switch retry {
                                case .latest: store.threadRevision += 1
                                case .earlier: readEarlier()
                                case .quote(let id): locate(id)
                                }
                            }
                            .buttonStyle(.crewdenSecondary)
                        }
                    }.padding(10)
                }
                if store.access.checkingAccess.contains(conversation.id) {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                } else if unavailable {
                    Text(L("这个话题已不可访问。", "This thread is no longer available."))
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    timeline(proxy)
                }
            }
        }
        .modifier(ChatWorkDestinations(navigation: work, store: store, conversation: liveConversation, openChat: openChat))
        .modifier(ConversationContacts(store: store, conversation: liveConversation, openChat: openChat, card: $card, peer: $peer))
        .modifier(GroupMentionDirectoryModifier(
            client: store.client,
            active: liveConversation.type == "group",
            scopeID: conversation.id,
            directory: mentionDirectory
        ))
        .chatWorkContacts(client: store.client, user: store.user, conversationID: conversation.id,
                          participants: liveConversation.participants, messages: visibleMessages, contacts: $workContacts)
        .transformEnvironment(\.avatarDirectory) { $0 = $0.includingHistory(visibleMessages) }
        .onChange(of: unavailable) { _, inaccessible in
            if inaccessible { work.activity = nil; work.destination = nil }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            Group {
                if canCompose {
                    composer
                } else if !unavailable && !store.access.checkingAccess.contains(conversation.id) && liveConversation.can_write == false {
                    readOnlyFooter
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
        .overlay(alignment: .top) {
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
        .task(id: copied) {
            if copied { try? await Task.sleep(for: .seconds(2)); if !Task.isCancelled { copied = false } }
        }
        .task(id: copiedLink) {
            if copiedLink { try? await Task.sleep(for: .seconds(2)); if !Task.isCancelled { copiedLink = false } }
        }
        .task(id: forwardedTarget?.id) {
            if forwardedTarget != nil { try? await Task.sleep(for: .seconds(4)); if !Task.isCancelled { forwardedTarget = nil } }
        }
        .sheet(item: $forwardingMessage) { targetMessage in
            ForwardMessageSheet(
                store: store,
                sourceConversation: liveConversation,
                sourceMessage: targetMessage,
                onForwarded: { target in forwardedTarget = target }
            )
        }
        .task(id: conversation.id) {
            do {
                let result: ItemsPage<ChatCommandSet> = try await store.client.get("/im/v1/conversations/\(conversation.id.pathComponent)/commands")
                commands = result.items
            } catch {}
        }
        .onChange(of: pickedPhotos) { _, selected in
            guard !selected.isEmpty else { return }
            Task { await addPickedMedia(selected) }
        }
        .onChange(of: draftText) { _, _ in dismissedCompletion = false }
        .photosPicker(isPresented: $pickingPhoto, selection: $pickedPhotos, maxSelectionCount: Self.maxDraftPhotos, matching: .any(of: [.images, .videos]))
        .sheet(isPresented: $showEmojiPicker) {
            emojiPickerSheetContent
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in Task { await uploadFiles(result) } }
        .fullScreenCover(isPresented: Binding(get: { previewDraftImage != nil }, set: { if !$0 { previewDraftImage = nil } })) {
            if let previewDraftImage {
                ImagePreview(image: previewDraftImage)
            }
        }
        .navigationTitle("")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        .toolbar {
            ToolbarItem(placement: .principal) {
                Button {
                    unreadAnchor.tripUserScroll()
                    followsTail = false
                    scrollToStartToken = UUID()
                } label: {
                    Text(resolvedHeaderTitle.text)
                        .font(.headline)
                        .foregroundStyle(NanoTheme.ink)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(resolvedHeaderTitle.text)
                .accessibilityHint(L("点击回到话题开头", "Tap to scroll to the start of the thread"))
                .accessibilityIdentifier("thread.headerTitle")
            }
            if canRenameTitle {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        renameDraft = resolvedHeaderTitle.isDefault ? "" : resolvedHeaderTitle.text
                        showingRenameAlert = true
                    } label: {
                        Image(systemName: "pencil")
                    }
                    .disabled(savingRename)
                    .accessibilityLabel(L("修改话题标题", "Rename thread"))
                    .accessibilityIdentifier("thread.renameTitle")
                }
            }
            if canFollow {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(window.following == true ? L("关注中", "Following") : L("关注", "Follow")) {
                        Task { await toggle() }
                    }.disabled(window.following == nil || changingFollow).accessibilityIdentifier("thread.follow")
                }
            }
        }
        .alert(L("修改话题标题", "Rename thread"), isPresented: $showingRenameAlert) {
            TextField(L("输入话题标题（最多 60 字）", "Enter thread title (max 60 chars)"), text: $renameDraft)
            Button(L("保存", "Save")) {
                Task { await saveThreadRename() }
            }
            Button(L("取消", "Cancel"), role: .cancel) {}
        } message: {
            Text(L("手动修改后的标题将永久保留，不再被自动覆盖。", "Manual titles stay locked and won't be overwritten automatically."))
        }
        .onChange(of: store.connection.isOnline) { _, isOnline in
            if isOnline && !confirmed {
                if loadingLatest {
                    pendingReconnectRefresh = true
                } else {
                    pendingReconnectRefresh = false
                    store.threadRevision += 1
                }
            }
        }
        .onChange(of: store.outbox.liveThreadConfirmationSeq[threadScopeKey] ?? 0) { _, _ in
            let updates = store.outbox.drainLiveThreadConfirmations(scopeKey: threadScopeKey)
            guard !updates.isEmpty else { return }
            if window.root != nil {
                for msg in updates {
                    window.upsertLiveReply(msg)
                }
                window.following = true
            } else {
                var merged = cachedWindow?.replies ?? []
                for msg in updates {
                    guard let sanitized = CachedThreadMessage(reply: msg) else { continue }
                    if let idx = merged.firstIndex(where: { $0.id == sanitized.id }) {
                        merged[idx] = sanitized
                    } else {
                        merged.append(sanitized)
                    }
                }
                let nextCount = max((cachedWindow?.replyCount ?? 0), merged.count)
                cachedWindow = CachedThreadWindow(root: cachedWindow?.root, replies: merged, replyCount: nextCount)
            }
        }
        .confirmationDialog(L("替换当前输入框中的草稿？", "Replace the current composer draft?"), isPresented: Binding(get: { confirmReeditKey != nil }, set: { if !$0 { confirmReeditKey = nil } }), titleVisibility: .visible) {
            Button(L("替换草稿", "Replace draft"), role: .destructive) {
                if let key = confirmReeditKey {
                    applyReedit(key)
                    confirmReeditKey = nil
                }
            }
            Button(L("取消", "Cancel"), role: .cancel) { confirmReeditKey = nil }
        }
    }

    private func applyThreadLifecycle<Content: View>(to content: Content) -> some View {
        content
            .onAppear {
                isAppeared = true
                store.openThreadRoot = root.id
                visibilityTracker.onVisibleIDsChanged = { ids in
                    visibleMessageIDs = ids
                }
                visibilityTracker.onBottomVisibleIDsChanged = { ids in
                    bottomVisibleMessageIDs = ids
                }
                visibleMessageIDs = visibilityTracker.visibleIDs
                bottomVisibleMessageIDs = visibilityTracker.bottomVisibleIDs
                submitVisibleThreadReads()
            }
            .onDisappear {
                isAppeared = false
                visibilityTracker.onVisibleIDsChanged = nil
                visibilityTracker.onBottomVisibleIDsChanged = nil
                visibilityTracker.reset()
                visibleMessageIDs = []
                bottomVisibleMessageIDs = []
                jumpSettleTask?.cancel()
                jumpSettleTask = nil
                jumpingToBottom = false
                paging?.cancel()
                cardPresentations.clear()
                if store.openThreadRoot == root.id { store.openThreadRoot = nil }
            }
            .onChange(of: visibleMessageIDs) { _, _ in
                submitVisibleThreadReads()
            }
            .onChange(of: canMarkThreadRead) { _, active in
                if active {
                    submitVisibleThreadReads()
                }
            }
            .onChange(of: visibleMessages.map(\.id)) { _, ids in
                visibilityTracker.prune(validIDs: Set(ids))
                submitVisibleThreadReads()
            }
            .task(id: Load(revision: store.threadRevision, cleanup: cleanup, checkingAccess: store.access.checkingAccess.contains(conversation.id))) {
                if !store.access.checkingAccess.contains(conversation.id) { await load() }
            }
    }

    private func timeline(_ proxy: ScrollViewProxy) -> some View {
        let rootPair = displayRootAndSummary
        let replies = displayReplies
        let summaryByID = cachedSummariesByID
        let timestampIDs = ChatTimelinePresentation.timestampMessageIDs(in: replies.map { TimelineItem(type: "message", message: $0) })
        let dividerCount = window.root?.thread?.reply_count
            ?? activeCachedWindow?.replyCount
            ?? rootPair.message.thread?.reply_count
            ?? replies.filter { $0.system_notice == nil }.count
        let showDivider = window.root != nil || hasUsableCache || dividerCount > 0 || !tailOptimistic.isEmpty
        return ScrollView {
            // Threads are page-bounded (15-20 replies per page via "Earlier replies"); eager VStack avoids
            // iOS LazyVStack recycling/height-estimation feedback loops with dynamic Markdown, task cards, and WebViews.
            VStack(alignment: .leading, spacing: 14) {
                row(rootPair.message, showTimestamp: true, cachedInteractiveSummary: rootPair.interactiveSummary)
                    .id(rootPair.message.id)
                if showDivider {
                    HStack {
                        line
                        Text(L("\(dividerCount) 条回复", "\(dividerCount) replies")).font(.caption).foregroundStyle(NanoTheme.muted)
                        line
                    }
                }
                if window.root != nil, acceptedCleanup == cleanup, window.nextBefore != nil {
                    Button(L("更早的回复", "Earlier replies")) { readEarlier() }
                        .buttonStyle(.crewdenChip)
                        .disabled(paging != nil)
                        .frame(maxWidth: .infinity)
                        .accessibilityIdentifier("thread.earlier")
                }
                if !replies.isEmpty {
                    ForEach(replies) { message in
                        VStack(alignment: .leading, spacing: 10) {
                            if unreadAnchor.entryFirstUnreadID == message.id {
                                ChatUnreadDividerView(accessibilityID: "thread.unreadDivider")
                                    .id("thread.unreadDivider")
                            }
                            row(message, showTimestamp: timestampIDs.contains(message.id), cachedInteractiveSummary: summaryByID[message.id])
                        }
                        .id(store.outbox.visualKey(for: message))
                    }
                } else if window.root == nil {
                    if !hasUsableCache && !loadingLatest && cacheChecked && (error != nil || isOfflineLike) {
                        Text(L("这个话题还没有已缓存的回复。", "No replies have been saved on this device."))
                            .font(.callout)
                            .foregroundStyle(NanoTheme.muted)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 24)
                            .accessibilityIdentifier("thread.offlineEmpty")
                    } else if !hasUsableCache {
                        ProgressView(L("正在加载回复…", "Loading replies…"))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 24)
                            .accessibilityIdentifier("thread.loading")
                    }
                }
                ForEach(tailOptimistic) { opt in
                    OptimisticBubbleView(
                        store: store,
                        item: opt,
                        participants: liveConversation.participants,
                        showSenderName: liveConversation.type == "group" || liveConversation.is_observer == true,
                        onRetry: { store.retryOptimistic(opt.key) },
                        onReedit: {
                            if !draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !draftPhotos.isEmpty || !uploadedFiles.isEmpty || !threadUploads.isEmpty || quote != nil {
                                confirmReeditKey = opt.key
                            } else {
                                applyReedit(opt.key)
                            }
                        },
                        onDelete: { store.cancelOptimistic(opt.key) }
                    )
                    .id(opt.key)
                }
            }.padding()
        }
        .scrollDismissesKeyboard(.interactively)
        .defaultScrollAnchor((targetReply == nil && !unreadAnchor.shouldDeferBottomAnchor) ? .bottom : .top, for: .initialOffset)
        .defaultScrollAnchor(.top, for: .alignment)
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { _, frame in
            visibilityTracker.updateViewport(frame)
        }
        .onScrollPhaseChange { _, phase, context in
            let wasUserScrolling = userScrolling
            userScrolling = phase == .interacting || phase == .decelerating
            if phase == .tracking || phase == .interacting {
                unreadAnchor.tripUserScroll()
                if jumpingToBottom {
                    jumpSettleTask?.cancel()
                    jumpSettleTask = nil
                    jumpingToBottom = false
                }
            }
            if userScrolling || (phase == .idle && wasUserScrolling) {
                followsTail = nearTail(context.geometry)
                if followsTail {
                    unseenWhileScrolledUp = 0
                    jumpingToBottom = false
                    jumpSettleTask?.cancel()
                    jumpSettleTask = nil
                }
            }
            if userScrolling && !followsTail { window.retainReadingPosition() }
        }
        .onScrollGeometryChange(for: Bool.self) { nearTail($0) } action: { _, near in
            isCurrentlyNearTail = near
            if userScrolling {
                followsTail = near
                if near { unseenWhileScrolledUp = 0 }
            } else if jumpingToBottom && near {
                jumpSettleTask?.cancel()
                jumpSettleTask = nil
                jumpingToBottom = false
                followsTail = true
                unseenWhileScrolledUp = 0
            }
        }
        .onScrollGeometryChange(for: TailScrollSize?.self) { geometry in
            guard geometry.contentSize.height > geometry.visibleRect.height else { return nil }
            return TailScrollSize(
                contentHeight: Int(round(geometry.contentSize.height)),
                visibleHeight: Int(round(geometry.visibleRect.height))
            )
        } action: { _, size in
            guard size != nil, followsTail, !userScrolling, window.hasCapturedInitialUnread,
                  !unreadAnchor.shouldDeferBottomAnchor,
                  (targetReply == nil || destination != nil),
                  let id = tailOptimistic.last?.key ?? replies.last?.id else { return }
            proxy.scrollTo(id, anchor: .bottom)
        }
        .overlay(alignment: .bottomTrailing) {
            let remainingUnread = ChatUnreadAnchorMetrics.countUnreadBelowViewport(
                messages: replies,
                entryFirstUnreadID: unreadAnchor.entryFirstUnreadID,
                lastWatermarkID: lastWatermarkMessageID,
                bottomVisibleIDs: bottomVisibleMessageIDs,
                selfUserID: store.user.id
            )
            let pillCount = max(remainingUnread, unseenWhileScrolledUp)
            if !jumpingToBottom, (!followsTail || pillCount > 0), let tailID = tailOptimistic.last?.key ?? replies.last?.id {
                ChatScrollToBottomPill(
                    unreadCount: pillCount,
                    accessibilityID: "thread.scrollToBottom"
                ) {
                    unreadAnchor.tripUserScroll()
                    jumpSettleTask?.cancel()
                    jumpingToBottom = true
                    unseenWhileScrolledUp = 0
                    withAnimation(.easeOut(duration: 0.2)) {
                        proxy.scrollTo(tailID, anchor: .bottom)
                    }
                    jumpSettleTask = Task { @MainActor in
                        try? await Task.sleep(for: .milliseconds(700))
                        guard !Task.isCancelled, jumpingToBottom, !userScrolling else { return }
                        jumpingToBottom = false
                        followsTail = true
                        proxy.scrollTo(tailID, anchor: .bottom)
                        if canMarkThreadRead, let liveTailID = window.tailID {
                            if await store.readStatus.markRead(conversation.id, messageID: liveTailID, receiptMessageIDs: []) {
                                lastWatermarkMessageID = liveTailID
                            }
                        }
                    }
                }
            }
        }
        .onChange(of: threadAnchorEvalKey, initial: true) { _, key in
            evaluateThreadUnreadAnchor(key)
        }
        .onChange(of: unreadAnchorTarget) { _, target in
            guard let target else { return }
            followsTail = false
            var transaction = Transaction(animation: nil)
            transaction.disablesAnimations = true
            withTransaction(transaction) {
                if unreadAnchor.entryFirstUnreadID == target.messageID {
                    proxy.scrollTo("thread.unreadDivider", anchor: .top)
                } else {
                    proxy.scrollTo(target.messageID, anchor: .top)
                }
            }
            Task { @MainActor in
                await Task.yield()
                await Task.yield()
                unreadAnchor.finishSettling()
                if isCurrentlyNearTail && !userScrolling {
                    followsTail = true
                    unseenWhileScrolledUp = 0
                }
            }
        }
        .onChange(of: replies.map(\.id), initial: true) { _, _ in
            trackUnseenThreadReplies(replies)
        }
        .onChange(of: window.hasCapturedInitialUnread, initial: true) { _, hydrated in
            if hydrated {
                trackUnseenThreadReplies(replies)
            }
        }
        .onChange(of: window.root == nil ? nil : targetReply, initial: true) { _, id in
            if let id { locate(id) }
        }
        .onChange(of: destination) { _, target in
            if let target {
                unreadAnchor.applyExplicitTarget()
                proxy.scrollTo(target.messageID, anchor: .center)
                highlightedID = target.messageID
                Task {
                    try? await Task.sleep(for: .milliseconds(1800))
                    if !Task.isCancelled && highlightedID == target.messageID { highlightedID = nil }
                }
            }
        }
        .onChange(of: prependAnchor) { _, target in
            if let target { proxy.scrollTo(target.messageID, anchor: .top) }
        }
        .onChange(of: Tail(isLive: window.root != nil, messageID: tailOptimistic.last?.key ?? replies.last?.id), initial: true) { _, tail in
            if followsTail, window.hasCapturedInitialUnread, !unreadAnchor.shouldDeferBottomAnchor, (targetReply == nil || destination != nil), let id = tail.messageID {
                proxy.scrollTo(id, anchor: .bottom)
            }
        }
        .onChange(of: scrollToStartToken) { _, token in
            guard token != nil else { return }
            withAnimation(.easeOut(duration: 0.25)) {
                proxy.scrollTo(rootPair.message.id, anchor: .top)
            }
        }
        .onChange(of: initialTailScrollToken) { _, token in
            guard token != nil, followsTail, !userScrolling,
                  let id = tailOptimistic.last?.key ?? replies.last?.id else { return }
            var transaction = Transaction(animation: nil)
            transaction.disablesAnimations = true
            withTransaction(transaction) {
                proxy.scrollTo(id, anchor: .bottom)
            }
        }
        .task(id: threadWatermarkTrigger) {
            let trigger = threadWatermarkTrigger
            guard trigger.canMark, let messageID = trigger.messageID else { return }
            let succeeded = await store.readStatus.markRead(conversation.id, messageID: messageID, receiptMessageIDs: [])
            guard !Task.isCancelled else { return }
            if succeeded {
                lastWatermarkMessageID = messageID
                if let retryEpoch = trigger.retryEpoch {
                    lastRetriedUnreadEpoch = retryEpoch
                }
            }
        }
        .onChange(of: cardIdentities(in: visibleMessages)) { _, identities in cardPresentations.prune(identities) }
        .onChange(of: store.interactionEpoch) { _, _ in cardPresentations.clear() }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didReceiveMemoryWarningNotification)) { _ in
            cardPresentations.releaseOffscreen()
        }
    }

    private var line: some View { Rectangle().fill(.separator).frame(height: 1) }

    private var threadAnchorEvalKey: ThreadAnchorEvalKey {
        ThreadAnchorEvalKey(
            hydrated: window.hasCapturedInitialUnread,
            firstUnreadID: window.initialFirstUnreadMessageID,
            loadedIDs: items.map(\.id),
            hasMoreOlder: window.nextBefore != nil,
            pagingActive: paging != nil,
            hasExplicitTarget: targetReply != nil || destination != nil
        )
    }

    private var threadWatermarkTrigger: ThreadWatermarkTrigger {
        let canMark = canMarkThreadRead && window.hasCapturedInitialUnread && !unreadAnchor.shouldSuppressInitialRead && !jumpingToBottom
        guard canMark else { return ThreadWatermarkTrigger(messageID: nil, canMark: false, retryEpoch: nil) }
        let candidate: String?
        if followsTail {
            candidate = window.tailID
        } else {
            candidate = ChatVisibleReceiptTracker.latestBottomVisibleMessageID(
                bottomVisibleIDs: bottomVisibleMessageIDs,
                in: items
            )
        }
        guard let candidate else {
            return ThreadWatermarkTrigger(messageID: nil, canMark: false, retryEpoch: nil)
        }
        let isAdvance = ChatUnreadAnchorMetrics.isMonotonicAdvance(candidateID: candidate, after: lastWatermarkMessageID, in: items)
        let isSameIDFreshUnreadRetry =
            candidate == lastWatermarkMessageID
            && followsTail
            && window.latestUnreadCount > 0
            && lastRetriedUnreadEpoch != window.unreadRefreshEpoch
        guard isAdvance || isSameIDFreshUnreadRetry else {
            return ThreadWatermarkTrigger(messageID: nil, canMark: false, retryEpoch: nil)
        }
        return ThreadWatermarkTrigger(
            messageID: candidate,
            canMark: true,
            retryEpoch: isSameIDFreshUnreadRetry ? window.unreadRefreshEpoch : nil
        )
    }

    private func evaluateThreadUnreadAnchor(_ key: ThreadAnchorEvalKey) {
        if key.hasExplicitTarget {
            unreadAnchor.applyExplicitTarget()
            return
        }
        let action = unreadAnchor.evaluate(
            firstUnreadMessageID: key.firstUnreadID,
            serverHydrated: key.hydrated,
            loadedMessageIDs: key.loadedIDs,
            hasMoreOlder: key.hasMoreOlder,
            isLoadingOlder: key.pagingActive,
            maxAutoPages: 6
        )
        switch action {
        case .anchor(let targetID):
            followsTail = false
            unreadAnchorTarget = QuoteDestination(messageID: targetID, requestID: UUID())
        case .fetchOlder:
            guard paging == nil else { return }
            followsTail = false
            startPaging { _ = try await prepend() }
        case .none:
            if key.hydrated && unreadAnchor.phase == .skipped && unreadAnchor.entryFirstUnreadID == nil
                && targetReply == nil && !userScrolling {
                let wasFollowing = followsTail
                followsTail = true
                if !wasFollowing && !isCurrentlyNearTail {
                    initialTailScrollToken = UUID()
                }
            }
        }
    }

    private func trackUnseenThreadReplies(_ replies: [ChatMessage]) {
        let added = replyTracker.observe(
            replies: replies,
            serverHydrated: window.hasCapturedInitialUnread,
            selfUserID: store.user.id
        )
        if !added.isEmpty {
            if !followsTail {
                unseenWhileScrolledUp += added.count
            }
            if !followsTail || phase != .active {
                unreadAnchor.recordLiveUnreadBookmark(added[0].id)
            }
        }
    }

    private func nearTail(_ geometry: ScrollGeometry) -> Bool {
        geometry.contentSize.height + geometry.contentInsets.bottom - geometry.visibleRect.maxY < 48
    }

    private func cardAction(_ message: ChatMessage) -> (() -> Void)? {
        if message.isSystemMessage {
            guard let actor = message.taskNoticeActor(in: liveConversation.participants) else { return nil }
            return { card = ChatCardTarget(actor: actor) }
        }
        guard message.sender.avatar_id?.hasPrefix("external:") != true else { return nil }
        let actor = liveConversation.participants.first(where: { $0.id == message.sender.id && $0.type == message.sender.type })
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

    private func appendMention(_ actor: ActorRef) {
        let current = draftText
        let existingLinks = draftTaskLinksValue
        let separator = current.isEmpty || current.last?.isWhitespace == true ? "" : " "
        let text = current + separator + ChatText.mention(actor, participants: liveConversation.participants) + " "
        store.composer.setThreadDraft(conversationID: conversation.id, rootMessageID: root.id, text: text, taskLinks: existingLinks)
        selection = NSRange(location: (text as NSString).length, length: 0)
        focusRequest = ComposerFocusRequest(selection: selection)
    }

    private func quickMentionAction(_ message: ChatMessage) -> (() -> Void)? {
        guard canCompose,
              let actor = ChatIdentityPresentation.canQuickMention(
                  message: message,
                  in: liveConversation,
                  selfID: store.user.id
              )
        else { return nil }
        return { appendMention(actor) }
    }

    private func contactForMention(_ actor: ActorRef) -> Contact? {
        if actor.type == "agent" {
            return store.directory.agentContacts[actor.id]
                ?? mentionDirectory.items.first { $0.kind == "agent" && $0.agent_id == actor.id }
        }
        let uid = actor.user_id ?? actor.id
        return mentionDirectory.items.first { $0.kind == "human" && $0.user_id == uid }
    }

    private func row(_ message: ChatMessage, showTimestamp: Bool, cachedInteractiveSummary: CachedInteractiveCardSummary? = nil) -> some View {
        VStack(spacing: 10) {
            if showTimestamp, let date = nanoDate(message.created_at) {
                Text(date, format: Calendar.current.isDateInToday(date) ? .dateTime.hour().minute() : .dateTime.year().month().day().hour().minute())
                    .font(.caption2).foregroundStyle(NanoTheme.muted).frame(maxWidth: .infinity)
            }
            ChatMessageView(client: store.client, chat: store, message: message, selfID: store.user.id,
                            participants: liveConversation.participants, showSenderName: liveConversation.type == "group" || liveConversation.is_observer == true,
                            readOnly: !isConfirmedLive || !canCompose, presentations: cardPresentations, locateQuote: locate,
                            openActivity: work.activityAction(for: message, contact: workContacts[message.sender.id]),
                            openCard: cardAction(message),
                            onLongPressMention: quickMentionAction(message),
                            onQuoteSelection: (canCompose && message.availableReply != nil)
                                ? { excerpt in
                                    guard let reply = message.availableReply(quotedText: excerpt) else { return }
                                    quote = reply
                                    focusRequest = ComposerFocusRequest(selection: selection)
                                }
                                : nil,
                            contextMenuActions: { AnyView(threadMessageActions(message)) },
                            cachedInteractiveSummary: cachedInteractiveSummary,
                            isOffline: isOfflineLike || (!store.connection.isOnline && error != nil) || (!loadingLatest && error != nil),
                            refreshed: { store.threadRevision += 1 })
        }
        .background(RoundedRectangle(cornerRadius: 12).fill(highlightedID == message.id ? NanoTheme.accent.opacity(0.14) : .clear))
        .animation(.easeInOut(duration: 0.25), value: highlightedID == message.id)
        .id(message.id)
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { _, frame in
            visibilityTracker.rowChanged(message.id, frame: frame)
        }
        .onDisappear {
            visibilityTracker.rowDisappeared(message.id)
        }
        .accessibilityElement(children: .contain)
        .accessibilityActions { if !message.isSystemMessage { threadMessageActions(message) } }
    }

    private func submitVisibleThreadReads() {
        guard canMarkThreadRead else { return }
        let ids = ChatVisibleReceiptTracker.receiptMessageIDs(
            visibleIDs: visibleMessageIDs,
            in: visibleMessages,
            selfUserID: store.user.id
        )
        if !ids.isEmpty {
            store.receipts.confirmMessageRead(ids, client: store.client)
        }
    }

    @ViewBuilder
    private func threadMessageActions(_ message: ChatMessage) -> some View {
        if let copyText = message.copyableBodyText(participants: liveConversation.participants) {
            Button(L("复制正文", "Copy message"), systemImage: "doc.on.doc") {
                UIPasteboard.general.string = copyText
                copied = true
            }
        }
        if message.canShare {
            Button(L("复制链接", "Copy link"), systemImage: "link") {
                UIPasteboard.general.string = MessageReferenceParser.canonicalURLString(
                    origin: store.client.baseURL,
                    conversationID: liveConversation.id,
                    messageID: message.id,
                    threadRootMessageID: message.thread_root_message_id
                )
                copiedLink = true
            }
            Button(L("转发", "Forward"), systemImage: "arrowshape.turn.up.right") {
                forwardingMessage = message
            }
        }
        if canCompose, let available = message.availableReply {
            Button(L("回复", "Reply"), systemImage: "arrowshape.turn.up.left") {
                quote = available
                focusRequest = ComposerFocusRequest(selection: selection)
            }
        }
        MessageWorkButton(action: work.workAction(for: message, contact: workContacts[message.sender.id], user: store.user))
    }

    private var readOnlyFooter: some View {
        VStack(spacing: 8) {
            Text(liveConversation.is_observer == true
                 ? L("Agent 协作 · 只读", "Agent collaboration · read only")
                 : liveConversation.dissolved_at != nil
                   ? L("已解散群历史 · 只读", "Dissolved group history · read only")
                   : liveConversation.write_blocked_reason == "agent_private"
                     ? L("该助手当前设为私有，暂不对外接收或发送消息", "This assistant is currently private and unavailable for external messages.")
                     : liveConversation.write_blocked_reason == "agent_project_restricted"
                       ? L("该助手仅面向同项目私密群成员开放，当前无法继续发送消息", "This assistant is open only to members sharing an active private project group and is currently read-only.")
                       : L("公开群 · 加入后可参与", "Public group · join to participate"))
                .font(.caption).foregroundStyle(.secondary).multilineTextAlignment(.center)
            if liveConversation.is_observer != true && liveConversation.dissolved_at == nil && liveConversation.visibility == "public" && liveConversation.is_member == false {
                Button(L("加入群聊", "Join group")) {
                    Task {
                        do {
                            let _: Conversation = try await store.client.send("/im/v1/conversations/\(conversation.id.pathComponent)/join", body: EmptyResponse())
                            await store.conversationUpdates.inspectConversation(conversation.id)
                            await store.conversationUpdates.loadConversations()
                            store.threadRevision += 1
                        } catch { self.error = error.localizedDescription }
                    }
                }
                .buttonStyle(.crewdenPrimary)
            }
        }
        .padding()
        .frame(maxWidth: .infinity)
        .background(.bar)
    }

    private var completion: ChatText.Completion? {
        guard editing, !composing, !dismissedCompletion else { return nil }
        return ChatText.completion(
            draftText,
            selection: selection,
            mentions: liveConversation.type == "group",
            participants: liveConversation.participants,
            taskLinks: draftTaskLinksValue
        )
    }

    private func commandChoices(_ completion: ChatText.Completion) -> [ChatText.CommandChoice] {
        ChatText.filterCommandChoices(
            commands,
            participants: liveConversation.participants,
            isGroup: liveConversation.type == "group",
            completion: completion
        )
    }

    private func selectCompletion(_ completion: ChatText.Completion, value: String) {
        let previous = draftText
        let existingLinks = draftTaskLinksValue
        let existingEmojis = draftEmojisValue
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
        store.composer.setThreadDraft(conversationID: conversation.id, rootMessageID: root.id, text: result.text, taskLinks: shiftedLinks, emojis: shiftedEmojis)
        selection = result.selection
        focusRequest = ComposerFocusRequest(selection: result.selection)
    }

    private var emojiPickerSheetContent: some View {
        EmojiPickerSheet(
            userID: store.user.id,
            onSelectInlineEmoji: { emoji, token in
                insertInlineEmoji(emojiID: emoji.id, token: token)
            },
            onSelectSticker: { sticker in
                voice.clearNotice()
                let selectedQuote = quote
                _ = store.enqueueThreadStickerSend(conversation.id, rootID: root.id, sticker: sticker, reply: selectedQuote)
                if selectedQuote != nil {
                    quote = nil
                }
                unreadAnchor.tripUserScroll()
                unreadAnchor.clearBookmark()
            }
        )
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    private func insertInlineEmoji(emojiID: String, token: String) {
        let inserted = ComposerInlineEmoji.insert(
            emojiID: emojiID,
            token: token,
            into: draftText,
            replacing: selection,
            taskLinks: draftTaskLinksValue,
            emojis: draftEmojisValue
        )
        store.composer.setThreadDraft(conversationID: conversation.id, rootMessageID: root.id, text: inserted.text, taskLinks: inserted.links, emojis: inserted.emojis)
        selection = inserted.selection
        focusRequest = ComposerFocusRequest(selection: inserted.selection)
    }

    private func completionPanel(_ completion: ChatText.Completion) -> some View {
        let members = ChatText.filterMentionParticipants(
            liveConversation.participants,
            selfID: store.user.id,
            query: completion.query,
            usernameFor: { contactForMention($0)?.username }
        )
        let choices = commandChoices(completion)
        let height = min(200, max(1, Double(completion.kind == .mention ? members.count : choices.count)) * (completion.kind == .mention ? mentionRowHeight : commandRowHeight))
        return VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(completion.kind == .mention ? L("提及成员", "Mention a member") : L("命令", "Commands"))
                    .font(.caption.weight(.semibold)).foregroundStyle(NanoTheme.muted)
                Spacer()
                Button { dismissedCompletion = true } label: { Image(systemName: "xmark").padding(10) }
                    .accessibilityLabel(L("关闭候选", "Dismiss suggestions"))
            }.padding(.leading, 12)
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    if completion.kind == .mention {
                        ForEach(members, id: \.id) { actor in
                            let mentionContact = contactForMention(actor)
                            let mentionDot: AgentPresenceDot? = actor.type == "agent" ? mentionContact?.avatarDotStatus : nil
                            Button { selectCompletion(completion, value: ChatText.mention(actor, participants: liveConversation.participants)) } label: {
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
        }
        .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(NanoTheme.border))
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let quote {
                HStack {
                    ChatReplyLabel(reply: quote, participants: liveConversation.participants)
                    Spacer()
                    Button { self.quote = nil } label: { Image(systemName: "xmark.circle.fill") }
                        .foregroundStyle(.secondary).accessibilityLabel(L("取消引用", "Remove quote"))
                }
            }
            if !draftPhotos.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 12) {
                        ForEach(draftPhotos) { item in
                            ZStack(alignment: .topTrailing) {
                                if let uiImage = store.uploads.localMediaImages.image(for: "draft://\(item.id.uuidString)") ?? UIImage(data: item.data) {
                                    Button { previewDraftImage = uiImage } label: {
                                        Image(uiImage: uiImage)
                                            .resizable().scaledToFill()
                                            .frame(width: 64, height: 64)
                                            .clipShape(RoundedRectangle(cornerRadius: 12))
                                            .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(NanoTheme.border, lineWidth: 0.5) }
                                    }.buttonStyle(.plain)
                                } else {
                                    RoundedRectangle(cornerRadius: 12)
                                        .fill(NanoTheme.canvas)
                                        .frame(width: 64, height: 64)
                                        .overlay { ProgressView().controlSize(.small) }
                                }
                                Button {
                                    store.media.removeThreadDraftPhoto(conversationID: conversation.id, rootMessageID: root.id, photoID: item.id)
                                } label: {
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
                            }
                            .frame(width: 64, height: 64)
                        }
                    }
                    .padding(.top, 8)
                    .padding(.trailing, 8)
                }
            }
            if !uploadedFiles.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack {
                        ForEach(uploadedFiles) { item in
                            HStack {
                                Image(systemName: item.isPlayableVideo ? "film" : "paperclip")
                                Text(item.file_name ?? (item.isPlayableVideo ? L("视频", "Video") : L("附件", "Attachment"))).lineLimit(1)
                                Button {
                                    store.uploads.threadUploadedFiles[threadScopeKey]?.removeAll { $0.id == item.id }
                                    if store.uploads.threadUploadedFiles[threadScopeKey]?.isEmpty == true {
                                        store.uploads.threadUploadedFiles[threadScopeKey] = nil
                                    }
                                } label: {
                                    Image(systemName: "xmark.circle.fill").frame(width: 28, height: 28).contentShape(Rectangle())
                                }.accessibilityLabel(L("移除附件", "Remove attachment"))
                            }.font(.caption).padding(8).background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 12))
                        }
                    }
                }
            }
            if !threadUploads.isEmpty {
                threadFileUploadStrip
            }
            if let completion,
               completion.kind == .mention || !commandChoices(completion).isEmpty || hasActiveAgent {
                completionPanel(completion)
            }
            VoiceDraftStatus(voice: voice, draft: draftText)
            let hasSendable = !draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !draftPhotos.isEmpty || !uploadedFiles.isEmpty
            if voice.isLocked {
                VoiceLockedBar(voice: voice, client: store.client)
            } else {
                HStack(alignment: .bottom, spacing: 8) {
                    Menu {
                        Button(L("照片与视频", "Photos & Videos"), systemImage: "photo.on.rectangle.angled") {
                            pickingPhoto = true
                        }
                        Button(L("文件", "Files"), systemImage: "doc") { importing = true }
                    } label: { Image(systemName: uploadingFiles ? "hourglass" : "plus.circle").font(.title2).padding(.vertical, 7) }
                        .disabled(uploadingFiles)
                        .accessibilityLabel(L("添加附件", "Add attachment"))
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
                    .accessibilityIdentifier("thread.composer.emoji.button")
                    .opacity(voice.isHolding ? 0 : 1)
                    .allowsHitTesting(!voice.isHolding)
                    HStack(alignment: .bottom, spacing: 2) {
                        ComposerTextView(
                            text: draftBinding,
                            taskLinks: draftTaskLinksBinding,
                            emojis: draftEmojisBinding,
                            selection: $selection,
                            editing: $editing,
                            composing: $composing,
                            focusRequest: focusRequest,
                            enabled: !voice.isRecording,
                            accessibilityName: L("写在话题里", "Reply in thread"),
                            pastedImage: { image in addDraftImage(image) },
                            onUpdateRichDraft: { text, links, emojis in
                                store.composer.setThreadDraft(conversationID: conversation.id, rootMessageID: root.id, text: text, taskLinks: links, emojis: emojis)
                            },
                            onOpenTaskLink: { url in openURL(url) }
                        )
                            .fixedSize(horizontal: false, vertical: true)
                            .overlay(alignment: .topLeading) {
                                if draftText.isEmpty {
                                    Text(liveConversation.type == "group" ? L("写在话题里，@ 提及成员", "Reply in thread, @ to mention") : L("写在话题里", "Reply in thread"))
                                        .foregroundStyle(NanoTheme.muted)
                                        .padding(.top, 9).padding(.leading, 5).allowsHitTesting(false)
                                }
                            }
                            .accessibilityIdentifier("thread.draft")
                            .opacity(voice.isHolding ? 0 : 1)
                            .allowsHitTesting(!voice.isHolding)
                        if hasSendable {
                            VoiceDraftButton(voice: voice, client: store.client, enabled: true, compact: true, hasDraftPreview: !draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                                .padding(.bottom, 2)
                        }
                    }
                    .padding(.leading, 10)
                    .padding(.trailing, hasSendable ? 4 : 10)
                    .background(voice.isHolding ? Color.clear : NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 18))
                    .overlay(RoundedRectangle(cornerRadius: 18).stroke(voice.isHolding ? Color.clear : NanoTheme.border))
                    .zIndex(hasSendable && voice.isHolding ? 20 : 0)
                    if hasSendable {
                        Button { send() } label: {
                            Image(systemName: "arrow.up.circle.fill")
                                .font(.system(size: 34))
                                .frame(width: 40, height: 40)
                        }
                        .disabled(voice.busy || !threadUploads.isEmpty)
                        .accessibilityLabel(L("发送", "Send")).accessibilityIdentifier("thread.send")
                        .opacity(voice.isHolding ? 0 : 1)
                        .allowsHitTesting(!voice.isHolding)
                    } else {
                        VoiceDraftButton(voice: voice, client: store.client, enabled: true, compact: false)
                    }
                }
                .background {
                    if voice.isHolding {
                        VoiceHoldingBar(voice: voice, trailingClearance: hasSendable ? 114 : 74)
                    }
                }
            }
        }
        .voiceDraftLifecycle(voice, draft: draftBinding, enabled: true, composing: composing, scopeID: root.id)
        .padding(.horizontal, 16).padding(.vertical, 10).background(NanoTheme.surface)
        .overlay(alignment: .top) { Rectangle().fill(NanoTheme.border).frame(height: 0.5) }
    }

    @ViewBuilder
    private var threadFileUploadStrip: some View {
        let uploadRows = VStack(alignment: .leading, spacing: 8) {
            ForEach(threadUploads) { item in
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Image(systemName: ChatAttachment.canonicalVideoMime(fileName: item.fileName, contentType: item.contentType) != nil ? "film" : "doc")
                            .foregroundStyle(NanoTheme.muted)
                        Text(item.fileName).lineLimit(1)
                        Spacer()
                        if item.uploading { ProgressView() }
                        else {
                            Button(L("移除", "Remove")) {
                                store.media.removeThreadUpload(conversationID: conversation.id, rootMessageID: root.id, uploadID: item.id)
                            }
                            .buttonStyle(.crewdenChip)
                            if item.retryable {
                                TimelineView(.periodic(from: .now, by: 1)) { context in
                                    let seconds = max(0, Int(ceil((item.retryAt ?? .distantPast).timeIntervalSince(context.date))))
                                    Button(seconds > 0 ? L("等待 \(seconds) 秒", "Wait \(seconds)s") : L("重试", "Retry")) {
                                        Task { await store.media.retryThreadUpload(conversationID: conversation.id, rootMessageID: root.id, uploadID: item.id) }
                                    }
                                    .buttonStyle(.crewdenChipAccent)
                                    .disabled(seconds > 0)
                                }
                            }
                        }
                    }
                    if let uploadError = item.error { Text(uploadError).foregroundStyle(.red) }
                }
                .font(.caption)
                .padding(8)
                .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 8))
            }
        }
        ViewThatFits(in: .vertical) {
            uploadRows
            ScrollView { uploadRows }.frame(maxHeight: 140)
        }
        let trimmedDraft = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
        if !uploadingFiles && !voice.busy && !trimmedDraft.isEmpty && threadUploads.contains(where: { $0.error != nil }) {
            Button(L("仅发送文字，保留附件", "Send text only; keep attachments")) {
                send(textOnly: true)
            }.buttonStyle(.crewdenOutline)
        }
    }

    private func addPickedMedia(_ selected: [PhotosPickerItem]) async {
        pickedPhotos = []
        for item in selected {
            let isVideo = item.supportedContentTypes.contains { $0.conforms(to: .movie) || $0.conforms(to: .video) }
            if isVideo {
                do {
                    guard let picked = try await item.loadTransferable(type: PickedVideoTransferable.self) else {
                        throw PickedVideoError.unreadable
                    }
                    defer { try? FileManager.default.removeItem(at: picked.tempURL.deletingLastPathComponent()) }
                    let data = try Data(contentsOf: picked.tempURL)
                    await store.media.addThreadUpload(
                        conversationID: conversation.id,
                        rootMessageID: root.id,
                        data: data,
                        name: picked.fileName,
                        type: picked.contentType
                    )
                } catch {
                    if !Task.isCancelled {
                        await store.media.addThreadUpload(
                            conversationID: conversation.id,
                            rootMessageID: root.id,
                            data: nil,
                            name: L("所选视频", "Selected video"),
                            type: "video/mp4",
                            error: error.localizedDescription
                        )
                    }
                }
                continue
            }
            guard remainingPhotoSlots > 0 else {
                error = L("单条消息最多选择 \(Self.maxDraftPhotos) 张图片。", "You can attach up to \(Self.maxDraftPhotos) photos per message.")
                continue
            }
            do {
                if let rawData = try await item.loadTransferable(type: Data.self) {
                    let prepared = await Task.detached(priority: .userInitiated) {
                        MediaImageDownsampler.prepareChatPhoto(from: rawData)
                    }.value
                    guard !Task.isCancelled, remainingPhotoSlots > 0 else { break }
                    if let photo = prepared {
                        _ = store.media.addThreadDraftPhoto(
                            conversationID: conversation.id,
                            rootMessageID: root.id,
                            data: photo.data,
                            fileName: "photo-\(UUID().uuidString.prefix(8)).\(photo.fileExtension)",
                            contentType: photo.contentType
                        )
                    }
                }
            } catch {
                await store.media.addThreadUpload(
                    conversationID: conversation.id,
                    rootMessageID: root.id,
                    data: nil,
                    name: L("所选图片", "Selected photo"),
                    type: "image/jpeg",
                    error: error.localizedDescription
                )
            }
        }
    }

    private func addDraftImage(_ image: UIImage) {
        guard remainingPhotoSlots > 0 else {
            error = L("单条消息最多选择 \(Self.maxDraftPhotos) 张图片。", "You can attach up to \(Self.maxDraftPhotos) photos per message.")
            return
        }
        Task {
            let prepared = await Task.detached(priority: .userInitiated) {
                MediaImageDownsampler.prepareChatPhoto(from: image)
            }.value
            guard !Task.isCancelled, remainingPhotoSlots > 0, let photo = prepared else { return }
            _ = store.media.addThreadDraftPhoto(
                conversationID: conversation.id,
                rootMessageID: root.id,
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
                    await store.media.addThreadUpload(
                        conversationID: conversation.id,
                        rootMessageID: root.id,
                        data: nil,
                        name: url.lastPathComponent,
                        type: type,
                        error: L("文件超过 25 MB 单文件上限。", "File exceeds the 25 MB size limit.")
                    )
                    continue
                }
                do {
                    let data = try Data(contentsOf: url)
                    await store.media.addThreadUpload(conversationID: conversation.id, rootMessageID: root.id, data: data, name: url.lastPathComponent, type: type)
                } catch {
                    await store.media.addThreadUpload(
                        conversationID: conversation.id,
                        rootMessageID: root.id,
                        data: nil,
                        name: url.lastPathComponent,
                        type: type,
                        error: L("无法读取此文件，请重新选择。", "This file could not be read. Please select it again.")
                    )
                }
            }
        } catch {
            // File picker cancellation/error stays isolated from thread history load state.
        }
    }

    private func load() async {
        let loadToken = UUID()
        latestLoadToken = loadToken
        defer { if latestLoadToken == loadToken { latestLoadToken = nil } }
        if acceptedCleanup != cleanup {
            paging?.cancel()
            window = ThreadReplyWindow()
            cachedWindow = nil
            cacheChecked = false
            confirmed = false
            acceptedCleanup = cleanup
        }
        if window.root == nil && !denied && !cacheChecked {
            let saved = await store.threads.cachedThreadWindow(conversationID: conversation.id, rootID: root.id)
            guard !Task.isCancelled else { return }
            cachedWindow = saved
            cacheChecked = true
        }
        do {
            let preLoadSeq = store.outbox.liveThreadConfirmationSeq[threadScopeKey] ?? 0
            repeat {
                let plan = window.range
                let (page, bridge) = try await ThreadReplyWindow.readLive(plan) { before, lower, limit in
                    try await readPage(before: before, lower: lower, limit: limit)
                }
                try Task.checkCancellation()
                if window.applyLive(page, bridge: bridge, for: plan) { break }
                // A reader requested history during the refresh. Revalidate the retained range instead.
            } while true
            if (store.outbox.liveThreadConfirmationSeq[threadScopeKey] ?? 0) == preLoadSeq {
                store.outbox.clearLiveThreadConfirmations(scopeKey: threadScopeKey)
            } else {
                for msg in store.outbox.drainLiveThreadConfirmations(scopeKey: threadScopeKey) {
                    window.upsertLiveReply(msg)
                }
            }
            confirmed = true; pendingReconnectRefresh = false; denied = false; cachedWindow = nil; cacheChecked = true
            if case .latest = retry { error = nil }
        } catch {
            guard !Task.isCancelled else { return }
            confirmed = false
            if pendingReconnectRefresh && store.connection.isOnline {
                pendingReconnectRefresh = false
                store.threadRevision += 1
                return
            }
            readFailed(error, retry: .latest)
        }
    }

    private func readPage(before: String?, lower: String? = nil, limit: Int = 15) async throws -> ThreadPage {
        let revision = cleanup
        func fetch() async throws -> ThreadPage {
            try await store.threads.readThreadPage(conversationID: conversation.id, rootID: root.id,
                                           before: before, fromCursor: lower, limit: limit)
        }
        do { return try await fetch() }
        catch is CancellationError {
            try Task.checkCancellation()
            // A discard in another conversation can invalidate the shared storage read generation.
            guard cleanup == revision, !unavailable else { throw CancellationError() }
            return try await fetch()
        }
    }

    private func readFailed(_ failure: Error, retry action: Retry) {
        if let api = failure as? APIError, api.isThreadUnavailable {
            paging?.cancel()
            denied = true; confirmed = false; window = ThreadReplyWindow(); cachedWindow = nil; cacheChecked = true
            error = nil
            return
        }
        retry = action
        error = failure.localizedDescription
    }

    private func readEarlier() {
        guard paging == nil else { return }
        followsTail = false
        let anchorID = items.first?.id
        startPaging {
            if try await prepend(), let anchorID {
                prependAnchor = QuoteDestination(messageID: anchorID, requestID: pageOwner)
            }
        }
    }

    private func prepend() async throws -> Bool {
        guard !unavailable, let before = window.nextBefore else { return false }
        window.retainReadingPosition()
        let page = try await readPage(before: before)
        try Task.checkCancellation()
        return window.prepend(page, before: before)
    }

    private func locate(_ id: String) {
        followsTail = false
        if id == root.id || displayReplies.contains(where: { $0.id == id }) {
            destination = QuoteDestination(messageID: id, requestID: UUID())
            return
        }
        guard isConfirmedLive else {
            retry = .latest
            error = L("更早的原文需要联网后查看。", "Connect to load an earlier quoted reply.")
            return
        }
        window.retainReadingPosition()
        startPaging(retry: .quote(id)) {
            while id != root.id && !items.contains(where: { $0.id == id }) {
                if !(try await prepend()) {
                    throw APIError(status: 0, detail: L("找不到这条原文。", "The original reply could not be found."))
                }
            }
            try Task.checkCancellation()
            // Scroll after SwiftUI has installed the final preceding page.
            destination = QuoteDestination(messageID: id, requestID: pageOwner)
        }
    }

    private func startPaging(retry action: Retry = .earlier, operation: @escaping @MainActor () async throws -> Void) {
        paging?.cancel()
        let owner = UUID()
        pageOwner = owner
        paging = Task {
            defer { if pageOwner == owner { paging = nil } }
            do {
                try await operation()
                if !Task.isCancelled { error = nil }
            } catch {
                if !Task.isCancelled { readFailed(error, retry: action) }
            }
        }
    }

    private func send(textOnly: Bool = false) {
        let text = draftText
        let links = draftTaskLinksValue
        let emojis = draftEmojisValue
        let photos = textOnly ? [] : draftPhotos
        let files = textOnly ? [] : uploadedFiles
        guard canCompose, !uploadingFiles, (textOnly || threadUploads.isEmpty),
              (!text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !photos.isEmpty || !files.isEmpty) else { return }
        let selectedQuote = quote
        guard store.enqueueThreadSend(conversation.id, rootID: root.id, text: text, taskLinks: links, emojis: emojis, reply: selectedQuote, photos: photos, attachments: files) != nil else { return }
        // 0ms composer release: clear immediately so user can keep typing without waiting on network.
        voice.clearNotice()
        if !textOnly {
            store.uploads.threadDraftPhotos[threadScopeKey] = nil
            store.uploads.threadUploadedFiles[threadScopeKey] = nil
        }
        store.composer.setThreadDraft(conversationID: conversation.id, rootMessageID: root.id, text: "", taskLinks: [], emojis: [])
        quote = nil
        unreadAnchor.tripUserScroll()
        unreadAnchor.clearBookmark()
        jumpingToBottom = false
        jumpSettleTask?.cancel()
        jumpSettleTask = nil
        unseenWhileScrolledUp = 0
        followsTail = true
    }

    private func applyReedit(_ key: String) {
        guard let payload = store.consumeOptimisticForReedit(key) else { return }
        let decodedLinks = ComposerTaskLink.decodeStoredDraft(payload.content, origin: store.client.baseURL)
        let hydrated = ComposerInlineEmoji.hydrate(text: decodedLinks.text, links: decodedLinks.links)
        store.media.restoreThreadDraftPhotos(conversationID: conversation.id, rootMessageID: root.id, photos: payload.photos)
        store.uploads.threadUploadedFiles[threadScopeKey] = payload.attachments.isEmpty ? nil : payload.attachments
        store.uploads.threadUploadDrafts[threadScopeKey] = nil
        store.composer.setThreadDraft(conversationID: conversation.id, rootMessageID: root.id, text: hydrated.text, taskLinks: hydrated.links, emojis: hydrated.emojis)
        quote = payload.reply
        let end = (hydrated.text as NSString).length
        selection = NSRange(location: end, length: 0)
        focusRequest = ComposerFocusRequest(selection: selection)
    }

    private func toggle() async {
        guard canFollow, let following = window.following, !changingFollow else { return }
        changingFollow = true
        defer { changingFollow = false }
        do {
            try await store.client.setThreadFollow(conversation.id, root: root.id, following: !following)
            window.following = !following
            error = nil
            store.threadRevision += 1
        } catch { self.error = error.localizedDescription }
    }

    private func saveThreadRename() async {
        guard canRenameTitle, !savingRename else { return }
        guard let valid = ChatText.validateManualThreadTitle(renameDraft) else {
            error = L("请输入 1 至 60 字的单行标题。", "Enter a single-line title (1–60 characters).")
            return
        }
        savingRename = true
        defer { savingRename = false }
        do {
            let reply = try await store.client.updateThreadTitle(conversation.id, root: root.id, title: valid)
            window.updateTitle(reply.title, source: reply.title_source)
            store.history.updateThreadTitle(in: conversation.id, root: root.id, title: reply.title, source: reply.title_source)
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }
}
