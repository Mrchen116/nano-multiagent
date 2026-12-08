import SwiftUI

struct TopicEntryButton: View {
    let summary: ThreadSummary
    let trailing: Bool
    var participants: [ActorRef] = []
    let open: () -> Void

    private var unreadCount: Int { max(0, summary.unread_count ?? 0) }

    var body: some View {
        Button(action: open) {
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
    @State private var window = ThreadReplyWindow()
    @State private var cached: [CachedThreadReply] = []
    @State private var acceptedCleanup: Int?
    @State private var confirmed = false
    @State private var denied = false
    @State private var visibleID: String?
    @State private var paging: Task<Void, Never>?
    @State private var pageOwner = UUID()
    private struct QuoteDestination: Equatable {
        let messageID: String
        let requestID: UUID
    }
    @State private var destination: QuoteDestination?
    @State private var retry: Retry = .latest
    private enum Retry { case latest, earlier, quote(String) }
    private struct Tail: Equatable {
        let isLive: Bool
        let messageID: String?
    }
    private struct Load: Equatable {
        let revision: Int
        let cleanup: Int
        let checkingAccess: Bool
    }
    @State private var voice = VoiceDraft()
    @State private var composing = false
    @State private var draft = ""
    @State private var quote: ChatReply?
    @State private var confirmReeditKey: String?
    @State private var changingFollow = false
    @State private var followsTail = true
    @State private var userScrolling = false
    @State private var error: String?
    private var cleanup: Int { store.threadCleanupRevision(conversation.id) }
    private var threadScopeKey: String { "\(conversation.id)::\(root.id)" }
    private var unavailable: Bool {
        denied || store.connection.requiresSignOut || store.revokedChats.contains(conversation.id) || store.checkingAccess.contains(conversation.id)
            || store.isThreadMessageDiscarded(root.id) || store.unavailableThreadRoots.contains(root.id)
    }
    private var offline: Bool {
        if case .offline = store.connection { return true }
        return false
    }
    private var writable: Bool {
        // Keep an opened thread writable offline so users can enqueue optimistic replies (matching Web & iOS main chat).
        (confirmed || window.root != nil) && !unavailable && acceptedCleanup == cleanup && conversation.can_write != false
    }
    private var items: [ChatMessage] {
        guard !unavailable, acceptedCleanup == cleanup else { return [] }
        return window.items.filter { !store.isThreadMessageDiscarded($0.id) }
    }
    private var tailOptimistic: [OptimisticMessage] {
        guard !unavailable, acceptedCleanup == cleanup, window.root != nil else { return [] }
        return store.optimisticTail(conversationID: conversation.id, threadRootID: root.id, confirmedMessages: items)
    }
    private var visibleMessages: [ChatMessage] {
        guard !unavailable, acceptedCleanup == cleanup, let liveRoot = window.root else { return [] }
        return [liveRoot] + items
    }
    private var cachedItems: [CachedThreadReply] {
        guard !unavailable, acceptedCleanup == cleanup else { return [] }
        return cached.filter { !store.isThreadMessageDiscarded($0.id) }
    }

    var body: some View {
        ScrollViewReader { proxy in
            VStack(spacing: 0) {
                if let error, !(offline && window.root == nil && !cachedItems.isEmpty) {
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
                        }
                    }.padding(8)
                }
                if store.checkingAccess.contains(conversation.id) {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                } else if unavailable {
                    Text(L("这个话题已不可访问。", "This thread is no longer available."))
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    timeline(proxy)
                }
            }
        }
        .modifier(ChatWorkDestinations(navigation: work, store: store, openChat: openChat))
        .chatWorkContacts(client: store.client, user: store.user, conversationID: conversation.id,
                          participants: conversation.participants, messages: visibleMessages, contacts: $workContacts)
        .transformEnvironment(\.avatarDirectory) { $0 = $0.includingHistory(visibleMessages) }
        .onChange(of: unavailable) { _, inaccessible in
            if inaccessible { work.activity = nil; work.destination = nil }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { if writable { composer } }
        .background(NanoTheme.canvas)
        .navigationTitle(L("话题", "Thread"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        .toolbar {
            if writable && conversation.type == "group" {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(window.following == true ? L("关注中", "Following") : L("关注", "Follow")) {
                        Task { await toggle() }
                    }.disabled(window.following == nil || changingFollow).accessibilityIdentifier("thread.follow")
                }
            }
        }
        .onChange(of: offline) { _, disconnected in
            if !disconnected && !confirmed { store.threadRevision += 1 }
        }
        .onChange(of: store.liveThreadConfirmationSeq[threadScopeKey] ?? 0) { _, _ in
            let updates = store.drainLiveThreadConfirmations(scopeKey: threadScopeKey)
            guard !updates.isEmpty else { return }
            for msg in updates {
                window.upsertLiveReply(msg)
            }
            window.following = true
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
        .onAppear {
            store.openThreadRoot = root.id
            let stored = store.threadDraft(conversationID: conversation.id, rootMessageID: root.id)
            if draft != stored { draft = stored }
        }
        .onChange(of: draft) { _, next in
            if store.threadDraft(conversationID: conversation.id, rootMessageID: root.id) != next {
                store.setThreadDraft(conversationID: conversation.id, rootMessageID: root.id, text: next)
            }
        }
        .onChange(of: store.threadDraft(conversationID: conversation.id, rootMessageID: root.id)) { _, stored in
            if draft != stored { draft = stored }
        }
        .onDisappear {
            paging?.cancel()
            if store.openThreadRoot == root.id { store.openThreadRoot = nil }
        }
        .task(id: Load(revision: store.threadRevision, cleanup: cleanup, checkingAccess: store.checkingAccess.contains(conversation.id))) {
            if !store.checkingAccess.contains(conversation.id) { await load() }
        }
    }

    private func timeline(_ proxy: ScrollViewProxy) -> some View {
        let replies = items
        return ScrollView {
            LazyVStack(alignment: .leading, spacing: 16) {
                if let liveRoot = window.root, acceptedCleanup == cleanup {
                    row(liveRoot)
                    HStack {
                        line
                        let count = liveRoot.thread?.reply_count ?? replies.filter { $0.system_notice == nil }.count
                        Text(L("\(count) 条回复", "\(count) replies")).font(.caption)
                        line
                    }
                    if window.nextBefore != nil {
                        Button(L("更早的回复", "Earlier replies")) { readEarlier() }
                            .disabled(paging != nil).accessibilityIdentifier("thread.earlier")
                    }
                    ForEach(replies) { message in
                        row(message)
                            .id(store.visualKey(for: message))
                            .onScrollVisibilityChange(threshold: 0.2) { visible in
                                if visible, writable, message.id == window.tailID {
                                    Task { await store.markRead(conversation.id, messageID: message.id) }
                                }
                            }
                    }
                    ForEach(tailOptimistic) { opt in
                        OptimisticBubbleView(
                            store: store,
                            item: opt,
                            participants: conversation.participants,
                            showSenderName: conversation.type == "group",
                            onRetry: { store.retryOptimistic(opt.key) },
                            onReedit: {
                                if !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                                    confirmReeditKey = opt.key
                                } else {
                                    applyReedit(opt.key)
                                }
                            },
                            onDelete: { store.deleteOptimistic(opt.key) }
                        )
                        .id(opt.key)
                    }
                } else {
                    if let localRoot = store.timelines[conversation.id]?.first(where: { $0.message?.id == root.id })?.message,
                       !localRoot.content.isEmpty {
                        Text(ChatText.display(localRoot.content, participants: conversation.participants))
                    }
                    if !cachedItems.isEmpty {
                        Text(L("已缓存 \(cachedItems.count) 条回复", "\(cachedItems.count) cached replies"))
                            .font(.caption).foregroundStyle(.secondary)
                        ForEach(cachedItems) { reply in
                            VStack(alignment: .leading, spacing: 4) {
                                Text(reply.senderName).font(.caption).foregroundStyle(.secondary)
                                Text(verbatim: reply.text.isEmpty ? L("附件", "Attachment") : reply.text)
                            }.id(reply.id)
                        }
                    } else if error != nil || (offline && acceptedCleanup == cleanup) {
                        Text(L("这个话题还没有已缓存的回复。", "No replies have been saved on this device."))
                    } else { ProgressView() }
                }
            }.scrollTargetLayout().padding().id(window.root != nil)
        }
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .defaultScrollAnchor(followsTail ? .bottom : nil, for: .sizeChanges)
        .scrollPosition(id: $visibleID, anchor: .top)
        .onScrollPhaseChange { _, phase, context in
            let wasUserScrolling = userScrolling
            userScrolling = phase == .interacting || phase == .decelerating
            if userScrolling || (phase == .idle && wasUserScrolling) { followsTail = nearTail(context.geometry) }
            if userScrolling && !followsTail { window.retainReadingPosition() }
        }
        .onScrollGeometryChange(for: Bool.self) { nearTail($0) } action: { _, near in
            if userScrolling { followsTail = near }
        }
        .onChange(of: window.root == nil ? nil : targetReply, initial: true) { _, id in
            if let id { locate(id) }
        }
        .onChange(of: destination) { _, target in
            if let target { proxy.scrollTo(target.messageID, anchor: .center) }
        }
        .onChange(of: Tail(isLive: window.root != nil, messageID: tailOptimistic.last?.key ?? replies.last?.id ?? cachedItems.last?.id)) { _, tail in
            if followsTail, (targetReply == nil || destination != nil), let id = tail.messageID { proxy.scrollTo(id, anchor: .bottom) }
        }
    }

    private var line: some View { Rectangle().fill(.separator).frame(height: 1) }

    private func nearTail(_ geometry: ScrollGeometry) -> Bool {
        geometry.contentSize.height + geometry.contentInsets.bottom - geometry.visibleRect.maxY < 48
    }

    private func row(_ message: ChatMessage) -> some View {
        ChatMessageView(client: store.client, chat: store, message: message, selfID: store.user.id,
                        participants: conversation.participants, showSenderName: conversation.type == "group",
                        readOnly: !writable, locateQuote: locate,
                        openActivity: work.activityAction(for: message, contact: workContacts[message.sender.id]),
                        refreshed: { store.threadRevision += 1 })
            .background(RoundedRectangle(cornerRadius: 12).fill(destination?.messageID == message.id ? NanoTheme.accent.opacity(0.14) : .clear))
            .id(message.id)
            .contextMenu {
                if writable && message.system_notice == nil && ["sent", "completed", "pending"].contains(message.delivery_status),
                   let available = message.availableReply {
                    Button(L("回复", "Reply"), systemImage: "arrowshape.turn.up.left") { quote = available }
                }
                MessageWorkButton(action: work.workAction(for: message, contact: workContacts[message.sender.id], user: store.user))
            }
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let quote {
                HStack {
                    VStack(alignment: .leading) {
                        Text(quote.sender.display_name ?? quote.sender.id).font(.caption.weight(.semibold))
                        Text(quote.preview(participants: conversation.participants))
                            .font(.caption).lineLimit(1)
                    }
                    Spacer()
                    Button(L("取消引用", "Cancel quote")) { self.quote = nil }.font(.caption)
                }
            }
            VoiceDraftStatus(voice: voice, draft: draft)
            let hasSendable = !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            if voice.isLocked {
                VoiceLockedBar(voice: voice, client: store.client)
            } else {
                HStack(alignment: .bottom, spacing: 8) {
                    HStack(alignment: .bottom, spacing: 2) {
                        ComposerTextView(text: $draft, selection: .constant(NSRange(location: 0, length: 0)),
                                         editing: .constant(false), composing: $composing, enabled: !voice.isRecording,
                                         accessibilityName: L("写在话题里", "Reply in thread"))
                            .fixedSize(horizontal: false, vertical: true)
                            .overlay(alignment: .topLeading) {
                                if draft.isEmpty {
                                    Text(L("写在话题里", "Reply in thread")).foregroundStyle(.secondary)
                                        .padding(.top, 9).padding(.leading, 5).allowsHitTesting(false)
                                }
                            }
                            .accessibilityIdentifier("thread.draft")
                            .opacity(voice.isHolding ? 0 : 1)
                            .allowsHitTesting(!voice.isHolding)
                        if hasSendable {
                            VoiceDraftButton(voice: voice, client: store.client, enabled: true, compact: true, hasDraftPreview: true)
                                .padding(.bottom, 2)
                        }
                    }
                    .zIndex(hasSendable && voice.isHolding ? 20 : 0)
                    if hasSendable {
                        Button { send() } label: {
                            Image(systemName: "arrow.up.circle.fill")
                                .font(.system(size: 32))
                                .frame(width: 38, height: 38)
                        }
                        .disabled(voice.busy)
                        .accessibilityLabel(L("发送", "Send")).accessibilityIdentifier("thread.send")
                        .opacity(voice.isHolding ? 0 : 1)
                        .allowsHitTesting(!voice.isHolding)
                    } else {
                        VoiceDraftButton(voice: voice, client: store.client, enabled: true, compact: false)
                    }
                }
                .background {
                    if voice.isHolding {
                        VoiceHoldingBar(voice: voice, trailingClearance: hasSendable ? 110 : 72)
                    }
                }
            }
        }
        .voiceDraftLifecycle(voice, draft: $draft, enabled: true, composing: composing, scopeID: root.id)
        .padding(12).background(.background, in: RoundedRectangle(cornerRadius: 14))
        .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(.separator) }.padding(12)
    }

    private func load() async {
        if acceptedCleanup != cleanup {
            paging?.cancel()
            window = ThreadReplyWindow()
            cached = []
            confirmed = false
        }
        if window.root == nil && !denied {
            let saved = await store.cachedThreadReplies(conversationID: conversation.id, rootID: root.id)
            guard !Task.isCancelled else { return }
            cached = saved
        }
        acceptedCleanup = cleanup
        do {
            let preLoadSeq = store.liveThreadConfirmationSeq[threadScopeKey] ?? 0
            repeat {
                let plan = window.range
                let (page, bridge) = try await ThreadReplyWindow.readLive(plan) { before, lower, limit in
                    try await readPage(before: before, lower: lower, limit: limit)
                }
                try Task.checkCancellation()
                if window.applyLive(page, bridge: bridge, for: plan) { break }
                // A reader requested history during the refresh. Revalidate the retained range instead.
            } while true
            if (store.liveThreadConfirmationSeq[threadScopeKey] ?? 0) == preLoadSeq {
                store.clearLiveThreadConfirmations(scopeKey: threadScopeKey)
            } else {
                for msg in store.drainLiveThreadConfirmations(scopeKey: threadScopeKey) {
                    window.upsertLiveReply(msg)
                }
            }
            confirmed = true; denied = false; cached = []
            if case .latest = retry { error = nil }
        } catch {
            guard !Task.isCancelled else { return }
            confirmed = false
            readFailed(error, retry: .latest)
        }
    }

    private func readPage(before: String?, lower: String? = nil, limit: Int = 15) async throws -> ThreadPage {
        let revision = cleanup
        func fetch() async throws -> ThreadPage {
            try await store.readThreadPage(conversationID: conversation.id, rootID: root.id,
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
            denied = true; confirmed = false; window = ThreadReplyWindow(); cached = []
        }
        retry = action
        error = failure.localizedDescription
    }

    private func readEarlier() {
        guard paging == nil else { return }
        followsTail = false
        startPaging { _ = try await prepend() }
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

    private func send() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard writable, !text.isEmpty else { return }
        let selectedQuote = quote
        guard store.enqueueThreadSend(conversation.id, rootID: root.id, text: text, reply: selectedQuote) != nil else { return }
        // 0ms composer release: clear immediately so user can keep typing without waiting on network.
        draft = ""
        store.setThreadDraft(conversationID: conversation.id, rootMessageID: root.id, text: "")
        quote = nil
        error = nil
        followsTail = true
    }

    private func applyReedit(_ key: String) {
        guard let payload = store.consumeOptimisticForReedit(key) else { return }
        draft = payload.content
        store.setThreadDraft(conversationID: conversation.id, rootMessageID: root.id, text: payload.content)
        quote = payload.reply
    }

    private func toggle() async {
        guard writable, let following = window.following, !changingFollow else { return }
        changingFollow = true
        defer { changingFollow = false }
        do {
            try await store.client.setThreadFollow(conversation.id, root: root.id, following: !following)
            window.following = !following
            error = nil
            store.threadRevision += 1
        } catch { self.error = error.localizedDescription }
    }
}
