import SwiftUI

struct ChatListView: View {
    @Bindable var store: ChatStore
    var currentUser: AuthUser? = nil
    let open: (String) -> Void
    let setupAssistant: () -> Void
    @Environment(\.teamDiscoveryEnabled) private var teamDiscoveryEnabled
    @State private var search = ""
    @FocusState private var searching: Bool
    @State private var personal: NativePersonalAgentState?
    private var personalID: String? {
        if let personal { return personal.creation == nil ? personal.binding?.conversation_id : nil }
        return store.inbox.conversations.first {
            $0.type == "direct"
                && $0.peerAgent?.role == "personal"
                && $0.peerAgent?.is_deleted != true
                && $0.participants.contains { $0.type == "user" && $0.id == store.user.id }
        }?.id
    }
    @State private var category = "all"
    @State private var joinRequestsPresented = false
    @State private var newChat = false
    @State private var distill = false
    /// Formats an unsent draft summary without polluting the pure-text `preview(_:)` used by search.
    static func draftSummary(text: String?, photoCount: Int, fileCount: Int = 0, videoCount: Int = 0) -> String? {
        if let raw = text {
            let trimmed = ComposerTaskLink.stripIconAttachment(raw)
            if !trimmed.isEmpty {
                return trimmed
                    .components(separatedBy: .whitespacesAndNewlines)
                    .filter { !$0.isEmpty }
                    .joined(separator: " ")
            }
        }
        if photoCount > 0 {
            return L("[图片]", "[Image]")
        }
        if videoCount > 0 {
            return L("[视频]", "[Video]")
        }
        if fileCount > 0 {
            return L("[文件]", "[File]")
        }
        return nil
    }

    @ViewBuilder
    private func rowPreview(conversationID: String?, fallback: String, lineLimit: Int, color: Color) -> some View {
        let isSearching = !search.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let readyAttachments = conversationID.flatMap { store.uploads.attachments[$0] } ?? []
        let activeUploads = conversationID.flatMap { store.uploads.uploadDrafts[$0] } ?? []
        let videoCount = readyAttachments.filter(\.isPlayableVideo).count
            + activeUploads.filter { ChatAttachment.canonicalVideoMime(fileName: $0.fileName, contentType: $0.contentType) != nil }.count
        if !isSearching,
           let conversationID,
           let draft = Self.draftSummary(
               text: store.composer.draftPreviewText(conversationID),
               photoCount: store.uploads.draftPhotos[conversationID]?.count ?? 0,
               fileCount: readyAttachments.count + activeUploads.count,
               videoCount: videoCount
           ) {
            (Text(L("[草稿] ", "[Draft] "))
                .foregroundStyle(NanoTheme.dangerText)
                .fontWeight(.semibold)
                + Text(DefaultEmojiCatalog.shared.localizeInlineEmojiPreview(draft)).foregroundStyle(color))
                .font(.subheadline)
                .lineLimit(lineLimit)
        } else {
            Text(fallback)
                .font(.subheadline)
                .foregroundStyle(color)
                .lineLimit(lineLimit)
        }
    }

    private func preview(_ chat: Conversation) -> String? {
        if let notice = chat.last_message_system_notice?.summary(content: chat.last_message_preview, participants: chat.participants) { return notice }
        let content: String?
        if let card = chat.last_message_card {
            let label = L("互动卡片", "Interactive card")
            content = card.title.map { "\(label) · \($0)" } ?? label
        } else if let sticker = chat.last_message_sticker {
            content = DefaultEmojiCatalog.shared.formatStickerPreview(sticker)
        } else if let raw = chat.last_message_preview {
            let cleaned = MessageReferenceParser.formatPreviewText(
                ChatText.plainPreview(raw, participants: chat.participants),
                origin: store.client.baseURL
            )
            content = cleaned.isEmpty ? nil : cleaned
        } else {
            content = nil
        }
        guard chat.last_message_system_notice == nil, chat.type == "group", let sender = chat.last_message_sender_name, let content, !content.isEmpty else { return content }
        return "\(sender): \(content)"
    }
    var filtered: [Conversation] {
        let trimmed = search.trimmingCharacters(in: .whitespacesAndNewlines)
        return store.inbox.conversations.filter {
            if category == "all" && trimmed.isEmpty && $0.is_observer == true { return false }
            return (category == "all" || $0.category == category)
                && (trimmed.isEmpty || $0.title.localizedCaseInsensitiveContains(trimmed) || (preview($0) ?? "").localizedCaseInsensitiveContains(trimmed))
        }
        .sorted { a, b in a.is_pinned != b.is_pinned ? a.is_pinned : (a.last_message_at ?? a.created_at) > (b.last_message_at ?? b.created_at) }
    }
    var body: some View {
        List {
            searchRow
                .listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 8, trailing: 16))
                .listRowSeparator(.hidden)
            if let user = currentUser, user.canManageTeam, let count = user.team?.pending_request_count, count > 0 {
                Button { joinRequestsPresented = true } label: {
                    HStack(spacing: 10) {
                        Image(systemName: "person.badge.plus")
                        Text(L("\(count) 人申请加入团队", "\(count) requests to join your team"))
                            .font(.subheadline.weight(.semibold))
                        Spacer()
                        Image(systemName: "chevron.right").font(.caption.bold())
                    }.foregroundStyle(NanoTheme.accent).padding(.vertical, 8)
                        .contentShape(Rectangle())
                }.buttonStyle(.plain)
                    .listRowSeparator(.hidden)
                    .accessibilityIdentifier("team.join-requests")
            }
            if let reason = store.storageDegradedReason {
                VStack(alignment: .leading, spacing: 6) {
                    Text(L("本次没有本地缓存", "No local cache this time")).font(.callout.weight(.semibold))
                    Text(reason).font(.caption).foregroundStyle(.secondary)
                    Button(L("重试", "Retry")) { Task { await store.retryStorage() } }
                        .buttonStyle(.crewdenChipAccent)
                }.listRowSeparator(.hidden)
            }
            if store.outbox.pendingCount > 0 {
                VStack(alignment: .leading, spacing: 6) {
                    Text(L("\(store.outbox.pendingCount) 条未确认的发送", "\(store.outbox.pendingCount) unconfirmed sends")).font(.callout.weight(.semibold))
                    Text(L("连接后会核对：仍在的会话可在其中查看，已无权访问的会被清除。",
                           "Checked once connected: sends in conversations you can still access stay visible, the rest are cleared."))
                        .font(.caption).foregroundStyle(.secondary)
                }.listRowSeparator(.hidden)
            }
            if store.inbox.listPhase == .failed || (store.inbox.listPhase == .loadingFirst && store.inbox.listError != nil) {
                loadFailure
            } else if store.inbox.listPhase == .loadingFirst {
                // A5: the count above is the whole story before the first successful sync; a
                // placeholder conversation row would be a row that cannot be opened.
                if store.outbox.pendingCount > 0 {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(L("本地还没有可显示的会话", "No conversations saved locally yet")).font(.callout)
                        Text(L("正在从服务器读取上次的会话列表…", "Reading your conversation list from the server…")).font(.caption).foregroundStyle(.secondary)
                    }.listRowSeparator(.hidden)
                } else { ProgressView(L("正在加载聊天…", "Loading conversations…")) }
            }
            if let error = store.inbox.listError, store.inbox.listPhase == .loaded || store.inbox.listPhase == .empty {
                CrewdenFeedbackBanner(error: error, retryTitle: L("重试", "Retry")) {
                    Task { await store.conversationUpdates.retryListError() }
                }
                .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16))
                .listRowSeparator(.hidden)
            }
            if showPersonalRow {
                if let chat = store.inbox.conversations.first(where: { $0.id == personalID }) {
                    let paStatus = personalDisplayStatus(agentID: personal?.binding?.agent_id ?? chat.peerAgent?.id)
                    personalRow(
                        chat: chat,
                        conversationID: chat.id,
                        name: chat.title,
                        identity: .conversation(chat, selfID: store.user.id),
                        displayStatus: paStatus
                    ) { open(chat.id) }
                        .modifier(ChatRowActions(
                            chat: chat,
                            allowPin: false,
                            allowMute: true,
                            allowMarkRead: true,
                            allowRemove: false,
                            isOnline: store.connection.isOnline,
                            patch: patch,
                            markRead: markAllRead,
                            remove: hideChat
                        ))
                } else if let binding = personal?.binding, let id = personalID {
                    let paStatus = personalDisplayStatus(agentID: binding.agent_id)
                    personalRow(
                        chat: nil,
                        conversationID: id,
                        name: binding.display_name,
                        identity: .personal(binding),
                        displayStatus: paStatus
                    ) { open(id) }
                } else if personal != nil {
                    setupRow
                }
            }
            filterRail
            ForEach(filtered.filter { !showPersonalRow || $0.id != personalID }) { chat in
                conversationRow(chat)
            }
            let trimmedQuery = search.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmedQuery.isEmpty {
                ChatMessageSearch(store: store, query: trimmedQuery, category: category, open: open)
            } else if filtered.isEmpty, [.empty, .loaded].contains(store.inbox.listPhase), personalID == nil || !showPersonalRow {
                VStack(spacing: 10) {
                    Text(category == "all" ? L("还没有聊天", "No conversations yet") : L("这里还没有会话", "No conversations here yet"))
                        .font(.headline)
                    if category != "network" {
                        Button(L("发起聊天", "Start a chat")) { newChat = true }.buttonStyle(.crewdenPrimary)
                    }
                }.frame(maxWidth: .infinity).padding(.vertical, 20).listRowSeparator(.hidden)
            }
        }
        .listStyle(.plain).scrollContentBackground(.hidden).background(NanoTheme.surface)
        .environment(\.defaultMinListRowHeight, 44)
        .scrollDismissesKeyboard(.interactively)
        .chatContinuityTitle(L("聊天", "Chats"), store: store, surface: .list)
            .onChange(of: teamDiscoveryEnabled, initial: true) { _, enabled in
                if !enabled && category == "people" { category = "all" }
            }
            .task { await readPersonal() }
            .onChange(of: store.connection.isOnline) { _, isOnline in
                if Self.shouldRecoverPersonalState(isOnline: isOnline, personal: personal) {
                    Task { await readPersonal() }
                }
            }
            .onReceive(NotificationCenter.default.publisher(for: .crewdenContactsInvalidated)) { note in
                guard note.object as? IMClient === store.client else { return }
                Task {
                    await readPersonal()
                    await store.conversationUpdates.loadConversations()
                }
            }
            .onReceive(NotificationCenter.default.publisher(for: .crewdenContactStatus)) { note in
                guard note.object as? IMClient === store.client,
                      let data = note.userInfo?["data"] as? JSONValue,
                      let paAgentID = personal?.binding?.agent_id,
                      data["agent_id"].stringValue == paAgentID,
                      data["runtime_unavailable"] != .null else { return }
                Task { await readPersonal() }
            }
            .refreshable {
                await store.conversationUpdates.loadConversations()
                await readPersonal()
                await store.directory.loadAgentHealthContacts()
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Button(L("整理会话知识", "Distill conversations"), systemImage: "sparkles") { distill = true }
                    } label: { Image(systemName: "ellipsis").foregroundStyle(NanoTheme.ink) }
                    .accessibilityLabel(L("更多聊天操作", "More conversation actions"))
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { newChat = true } label: { Image(systemName: "square.and.pencil") }
                        .buttonStyle(.glassProminent).tint(NanoTheme.accent)
                        .accessibilityLabel(L("新建聊天", "New conversation"))
                }
            }
            .sheet(isPresented: $joinRequestsPresented) {
                if let user = currentUser {
                    TeamJoinRequestsSheet(client: store.client, user: user, refreshRevision: store.joinRequestsRevision) {
                        Task { _ = try? await store.client.session.updateUser() }
                    }
                }
            }
            .sheet(isPresented: $newChat) { NewChatView(client: store.client, user: store.user) { chat in newChat = false; Task { await store.conversationUpdates.loadConversations() }; open(chat.id) } }
            .sheet(isPresented: $distill) { DistillView(store: store) { id, text in store.setDraft(id, text); distill = false; open(id) } }
    }
    private var showPersonalRow: Bool { search.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && (category == "all" || category == "agent") }
    static func shouldRecoverPersonalState(isOnline: Bool, personal: NativePersonalAgentState?) -> Bool {
        isOnline && personal == nil
    }

    static func resolvePersonalState(
        existing: NativePersonalAgentState?,
        fetch: () async throws -> NativePersonalAgentState
    ) async -> NativePersonalAgentState? {
        do {
            let state = try await fetch()
            try Task.checkCancellation()
            return state
        } catch let error as APIError where error.status == 403 {
            return nil
        } catch {
            return existing
        }
    }

    private func readPersonal() async {
        personal = await Self.resolvePersonalState(existing: personal) {
            try await store.client.get("/im/v1/personal-agent")
        }
    }
    private var searchRow: some View {
        HStack(spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").font(.subheadline.weight(.medium)).foregroundStyle(NanoTheme.muted)
                TextField(L("搜索聊天", "Search conversations"), text: $search)
                    .focused($searching).font(.subheadline).submitLabel(.search)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                if !search.isEmpty {
                    Button { search = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(NanoTheme.muted) }
                        .buttonStyle(.plain).accessibilityLabel(L("清除搜索", "Clear search"))
                }
            }
            .padding(.horizontal, 13).frame(minHeight: 44)
            .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 13))
            .overlay { if searching { RoundedRectangle(cornerRadius: 13).strokeBorder(NanoTheme.accent, lineWidth: 1) } }
            if searching {
                Button(L("取消", "Cancel")) { search = ""; searching = false }
                    .buttonStyle(.plain).font(.subheadline.weight(.medium)).foregroundStyle(NanoTheme.accent)
            }
        }
    }

    private var filterRail: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 4) {
                categoryButton("all", L("全部", "All"))
                if teamDiscoveryEnabled {
                    categoryButton("people", L("同事", "People"))
                }
                categoryButton("agent", L("助手", "Assistants")); categoryButton("group", L("群聊", "Groups"))
                categoryButton("network", L("AI 协作", "Network"))
            }
        }.listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
            .listRowSeparator(.hidden)
    }

    private func personalDisplayStatus(agentID: String?) -> AgentDisplayStatusContract? {
        let bindingUnavailable = personal?.binding?.status == "unavailable"
        if let agentID, let contact = store.directory.agentContacts[agentID] {
            let unavailable = contact.runtime_unavailable ?? bindingUnavailable
            return resolveAgentDisplayStatus(
                nodeStatus: contact.status,
                healthState: contact.health?.state,
                lifecycleDisabled: contact.lifecycle_disabled == true,
                lifecycleStopping: contact.lifecycle_stopping == true,
                isDeleted: false,
                runtimeUnavailable: unavailable
            )
        }
        return bindingUnavailable ? .offline : nil
    }

    private func personalRow(chat: Conversation?, conversationID: String?, name: String, identity: AvatarIdentity,
                             displayStatus: AgentDisplayStatusContract? = nil, open: @escaping () -> Void) -> some View {
        let emptyPrompt = chat != nil && chat?.last_message_at == nil
            ? L("开始第一次交办", "Start your first request") : L("打开聊天", "Open chat")
        let rowID = chat?.id ?? conversationID
        let presence = displayStatus.flatMap(resolveAgentAvatarDot)
        return Button(action: open) {
            HStack(spacing: 12) {
                AvatarView(id: identity, size: 55, presence: presence)
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 6) {
                        Text(L("我的个人助手", "My personal assistant")).font(.caption2.weight(.semibold))
                            .foregroundStyle(NanoTheme.accent)
                        Spacer(minLength: 0)
                        if let time = chat?.last_message_at { NanoTimestamp(value: time) }
                    }
                    HStack(spacing: 6) {
                        Text(name).font(.system(.headline, design: .rounded, weight: .bold)).foregroundStyle(NanoTheme.ink).lineLimit(1)
                        if displayStatus == .disabled {
                            CrewdenStatusPill(text: L("已停用", "Disabled"), tone: .neutral)
                        }
                        if chat?.is_muted == true { Image(systemName: "bell.slash.fill").font(.caption2).foregroundStyle(NanoTheme.muted) }
                        if chat?.run_state == "running" { Label(L("进行中", "Running"), systemImage: "ellipsis.circle").font(.caption).foregroundStyle(NanoTheme.accent) }
                    }
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        if let rowID, store.outbox.hasFailedSends(rowID) { FailedSendBadgeView() }
                        rowPreview(
                            conversationID: rowID,
                            fallback: chat.flatMap(preview) ?? emptyPrompt,
                            lineLimit: 2,
                            color: NanoTheme.ink.opacity(0.8)
                        )
                        Spacer(minLength: 0)
                        if let chat { unreadSegmentsBadge(chat) }
                    }
                }
            }
            .padding(.horizontal, 13).padding(.vertical, 10)
            .background(NanoTheme.softAccent.opacity(0.70), in: RoundedRectangle(cornerRadius: 18))
            .contentShape(Rectangle())
        }.buttonStyle(.plain)
            .accessibilityHint(L("打开个人助手聊天", "Open personal assistant chat"))
            .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16))
            .listRowSeparator(.hidden)
    }

    private var setupRow: some View {
        Button(action: setupAssistant) {
            HStack(spacing: 12) {
                PortraitPreview(personal: true, variant: 0, size: 50)
                Text(personal?.creation == nil ? L("创建个人助手", "Create personal assistant") : L("继续设置个人助手", "Continue assistant setup"))
                    .font(.headline).foregroundStyle(NanoTheme.ink)
                Spacer()
                Image(systemName: "arrow.right").font(.subheadline.weight(.semibold)).foregroundStyle(NanoTheme.accent)
            }.padding(.vertical, 10).padding(.horizontal, 14)
                .background(NanoTheme.softAccent.opacity(0.70), in: RoundedRectangle(cornerRadius: 18))
                .contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityIdentifier("assistant.setup.entry")
            .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16)).listRowSeparator(.hidden)
    }

    private func conversationRow(_ chat: Conversation) -> some View {
        let directAgentID: String? = (chat.category == "agent" && chat.is_observer != true && chat.direct_kind != "agent-agent")
            ? chat.peerAgent?.id : nil
        let rowStatus = store.directory.agentDisplayStatus(for: directAgentID)
        let rowPresence = store.directory.agentAvatarDot(for: directAgentID)
        let writablePrefs = chat.is_observer != true
            && !(chat.can_write == false && !["agent_private", "agent_project_restricted"].contains(chat.write_blocked_reason ?? ""))
        let allowRemove = chat.id != personalID && chat.is_hidden != true
        return Button { open(chat.id) } label: {
            HStack(spacing: 12) {
                AvatarView(id: .conversation(chat, selfID: store.user.id), size: 42, presence: rowPresence)
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 5) {
                        Text(chat.title).font(.body.weight(chat.unread_count > 0 ? .bold : .semibold))
                            .foregroundStyle(NanoTheme.ink).lineLimit(1)
                        if rowStatus == .disabled {
                            CrewdenStatusPill(text: L("已停用", "Disabled"), tone: .neutral)
                        }
                        if chat.is_pinned { Image(systemName: "pin.fill").font(.caption2).foregroundStyle(NanoTheme.muted) }
                        if chat.is_muted { Image(systemName: "bell.slash.fill").font(.caption2).foregroundStyle(NanoTheme.muted) }
                        Spacer(minLength: 0)
                        if let time = chat.last_message_at { NanoTimestamp(value: time) }
                    }
                    HStack(spacing: 6) {
                        if store.outbox.hasFailedSends(chat.id) { FailedSendBadgeView() }
                        if chat.run_state == "running" { Label(L("进行中", "Running"), systemImage: "ellipsis.circle").font(.caption).foregroundStyle(NanoTheme.accent) }
                        rowPreview(
                            conversationID: chat.id,
                            fallback: preview(chat) ?? L("开始聊天", "Start a conversation"),
                            lineLimit: 1,
                            color: NanoTheme.muted
                        )
                        Spacer(minLength: 0)
                        unreadSegmentsBadge(chat)
                    }
                }
            }.padding(.vertical, 8).frame(minHeight: 60).contentShape(Rectangle())
        }.buttonStyle(.plain)
            .listRowInsets(EdgeInsets(top: 0, leading: 18, bottom: 0, trailing: 16))
            .listRowSeparator(.hidden)
            .modifier(ChatRowActions(
                chat: chat,
                allowPin: writablePrefs && chat.id != personalID && chat.is_hidden != true,
                allowMute: writablePrefs,
                allowMarkRead: writablePrefs,
                allowRemove: allowRemove,
                isOnline: store.connection.isOnline,
                patch: patch,
                markRead: markAllRead,
                remove: hideChat
            ))
    }

    @ViewBuilder
    private func unreadSegmentsBadge(_ chat: Conversation) -> some View {
        let segments = chat.unreadSegments()
        if segments.main > 0 || segments.threads > 0 {
            let mainText = segments.main > 99 ? "99+" : String(segments.main)
            let threadText = L("话题 \(segments.threads)", segments.threads == 1 ? "1 thread" : "\(segments.threads) threads")
            let isThreadOnly = segments.main == 0 && segments.threads > 0
            let foreground: Color = chat.is_muted
                ? NanoTheme.muted
                : (isThreadOnly ? NanoTheme.accent : Color("Surface"))
            let background: Color = chat.is_muted
                ? NanoTheme.muted.opacity(0.18)
                : (isThreadOnly ? NanoTheme.accent.opacity(0.14) : NanoTheme.accent)
            HStack(spacing: 3) {
                if segments.main > 0 {
                    Text(mainText).monospacedDigit()
                }
                if segments.main > 0 && segments.threads > 0 {
                    Text("·").opacity(0.75)
                }
                if segments.threads > 0 {
                    Text(threadText)
                }
            }
            .font(.caption2.bold())
            .lineLimit(1)
            .fixedSize()
            .foregroundStyle(foreground)
            .padding(.horizontal, 6)
            .frame(minWidth: 20, minHeight: 20)
            .background(background, in: Capsule())
            .accessibilityLabel(
                segments.main > 0 && segments.threads > 0
                    ? L("\(segments.main) 条未读，\(threadText)", "\(segments.main) unread, \(threadText)")
                    : segments.threads > 0
                        ? threadText
                        : L("\(segments.main) 条未读", "\(segments.main) unread")
            )
        }
    }

    /// A3. A first load with nothing to show must not claim "no conversations" — it may be the
    /// network or the service, and the two say different things.
    private var loadFailure: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(L("无法加载聊天", "Could not load chats"), systemImage: "cloud").font(.callout.weight(.semibold))
            Text(store.readFailureBody(.list)).font(.caption).foregroundStyle(.secondary)
            Button(L("重试", "Retry")) { Task { await store.conversationUpdates.loadConversations() } }
                .buttonStyle(.crewdenSecondary)
        }.listRowSeparator(.hidden)
    }
    private func categoryButton(_ value: String, _ title: String) -> some View {
        Button { category = value } label: {
            Text(title).font(.footnote.weight(category == value ? .bold : .medium)).fixedSize()
                .foregroundStyle(category == value ? NanoTheme.accent : NanoTheme.muted)
                .padding(.horizontal, 12).padding(.vertical, 6)
                .background(category == value ? NanoTheme.softAccent : Color.clear, in: Capsule())
                .frame(minHeight: 44).contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityAddTraits(category == value ? .isSelected : [])
    }
    private func patch(_ chat: Conversation, _ key: String, _ value: Bool) {
        Task { await store.conversationUpdates.updateConversationPreference(chat.id, key: key, value: value) }
    }
    private func markAllRead(_ chat: Conversation) {
        Task { await store.readStatus.markConversationAllRead(chat.id) }
    }
    private func hideChat(_ chat: Conversation) {
        guard store.connection.isOnline, chat.id != personalID, chat.is_hidden != true else { return }
        Task {
            do {
                try await store.conversationUpdates.hideConversation(chat.id)
            } catch {
                store.inbox.listError = L("移出失败，请稍后重试", "Failed to remove. Try again.")
            }
        }
    }
}

private struct ChatRowActions: ViewModifier {
    let chat: Conversation
    var allowPin: Bool = true
    var allowMute: Bool = true
    var allowMarkRead: Bool = true
    var allowRemove: Bool = false
    var isOnline: Bool = true
    let patch: (Conversation, String, Bool) -> Void
    let markRead: (Conversation) -> Void
    let remove: (Conversation) -> Void
    private var hasUnread: Bool {
        let segments = chat.unreadSegments()
        return segments.main > 0 || segments.threads > 0
    }
    private var hasPrimaryActions: Bool {
        allowPin || allowMute || (allowMarkRead && hasUnread)
    }
    func body(content: Content) -> some View {
        if !hasPrimaryActions && !allowRemove { content }
        else {
            content.contextMenu {
                if allowPin { pinButton }
                if allowMute { muteButton }
                if allowMarkRead && hasUnread { markReadButton }
                if allowRemove {
                    if hasPrimaryActions { Divider() }
                    removeMenuButton.disabled(!isOnline)
                }
            }.swipeActions(edge: .leading, allowsFullSwipe: false) {
                if allowPin { pinButton.tint(NanoTheme.accent) }
            }
            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                if allowRemove { removeSwipeButton.tint(.red).disabled(!isOnline) }
                if allowMute { muteButton.tint(.gray) }
                if allowMarkRead && hasUnread { markReadButton.tint(NanoTheme.accent) }
            }
        }
    }
    private var pinButton: some View {
        Button { patch(chat, "is_pinned", !chat.is_pinned) } label: {
            Label(chat.is_pinned ? L("取消置顶", "Unpin") : L("置顶", "Pin"), systemImage: chat.is_pinned ? "pin.slash" : "pin")
        }
    }
    private var muteButton: some View {
        Button { patch(chat, "is_muted", !chat.is_muted) } label: {
            Label(chat.is_muted ? L("取消静音", "Unmute") : L("静音", "Mute"), systemImage: chat.is_muted ? "bell" : "bell.slash")
        }
    }
    private var markReadButton: some View {
        Button { markRead(chat) } label: {
            Label(L("标为已读", "Mark as read"), systemImage: "checkmark.circle")
        }
    }
    private var removeMenuButton: some View {
        Button(role: .destructive) { remove(chat) } label: {
            Label(
                isOnline ? L("移出列表", "Remove from list") : L("移出列表（离线）", "Remove from list (Offline)"),
                systemImage: "eye.slash"
            )
        }
    }
    private var removeSwipeButton: some View {
        Button { remove(chat) } label: {
            Label(L("移出", "Remove"), systemImage: "eye.slash")
        }
    }
}

struct DistillView: View {
    @Bindable var store: ChatStore
    let completed: (String, String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var selected: Set<String> = []
    @State private var execution = ""
    @State private var scope = "agent"
    @State private var error: String?
    @State private var busy = false
    private var candidates: [Conversation] { store.inbox.conversations.filter { $0.category == "agent" && $0.source_agent_id != nil && $0.source_node_id != nil && $0.run_state != "running" } }
    var body: some View {
        NavigationStack {
            CrewdenFormPage {
                if candidates.isEmpty {
                    CrewdenSection(contentPadding: EdgeInsets(top: 22, leading: 16, bottom: 22, trailing: 16)) {
                        ContentUnavailableView(L("还没有可整理的对话", "No conversations to distill yet"), systemImage: "text.bubble",
                            description: Text(L("和助手完成一轮对话后，就可以在这里把它整理成笔记草稿。", "Finish a conversation with an assistant to turn it into a draft note here.")))
                    }
                } else {
                    CrewdenSection(
                        L("从哪些对话整理？", "Choose conversations"),
                        footer: L("一次可以整理同一节点上的多段对话。", "Choose conversations from one node at a time.")
                    ) {
                        ForEach(Array(candidates.enumerated()), id: \.element.id) { index, item in
                            if index > 0 { CrewdenDivider() }
                            CrewdenToggleRow(
                                title: item.title,
                                subtitle: item.source_node_id.map { L("节点：", "Node: ") + $0 },
                                isOn: Binding(get: { selected.contains(item.id) }, set: {
                                    if $0 { selected.insert(item.id) } else { selected.remove(item.id) }
                                    if !executionCandidates.contains(execution) { execution = executionCandidates.count == 1 ? executionCandidates[0] : "" }
                                })
                            )
                            .disabled(busy || (selectedNode != nil && selectedNode != item.source_node_id))
                        }
                    }

                    if !selected.isEmpty {
                        CrewdenSection(L("整理目标", "Destination")) {
                            let executionLabel: String = {
                                guard !execution.isEmpty else { return L("请选择", "Select") }
                                return candidates.first { $0.source_agent_id == execution }?.peerAgent?.display_name
                                    ?? candidates.first { $0.source_agent_id == execution }?.title
                                    ?? execution
                            }()
                            Menu {
                                Picker(L("交给谁整理", "Choose an assistant"), selection: $execution) {
                                    Text(L("请选择", "Select")).tag("")
                                    ForEach(executionCandidates, id: \.self) { id in
                                        Text(candidates.first { $0.source_agent_id == id }?.peerAgent?.display_name ?? candidates.first { $0.source_agent_id == id }?.title ?? id).tag(id)
                                    }
                                }
                            } label: {
                                CrewdenRow(L("交给谁整理", "Choose an assistant"), subtitle: executionLabel, symbol: "sparkles", tone: .brand) {
                                    Image(systemName: "chevron.up.chevron.down").font(.caption).foregroundStyle(NanoTheme.accent)
                                }
                            }
                            .buttonStyle(.plain)
                            .disabled(busy)

                            CrewdenDivider()

                            VStack(alignment: .leading, spacing: 8) {
                                Text(L("保存范围", "Scope")).font(.caption.weight(.medium)).foregroundStyle(NanoTheme.muted)
                                CrewdenSegmentControl(
                                    options: [
                                        CrewdenSegmentOption(value: "agent", title: L("此助手", "This assistant")),
                                        CrewdenSegmentOption(value: "global", title: L("全局", "Global")),
                                    ],
                                    selection: $scope,
                                    disabled: busy
                                )
                            }
                            .padding(.horizontal, 14)
                            .padding(.vertical, 10)
                        }

                        CrewdenFeedbackBanner(error: error)

                        Button {
                            Task { await create() }
                        } label: {
                            HStack(spacing: 6) {
                                if busy { ProgressView().controlSize(.mini).tint(NanoTheme.accentForeground) }
                                Text(busy ? L("正在生成草稿…", "Generating draft…") : L("生成待发草稿", "Generate draft"))
                            }
                        }
                        .buttonStyle(.crewdenPrimaryFull)
                        .disabled(busy || execution.isEmpty)
                    }
                }
            }
            .navigationTitle(L("整理知识", "Distill knowledge"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(L("取消", "Cancel")) { dismiss() }.disabled(busy) } }
        }
        .interactiveDismissDisabled(busy)
    }
    private var selectedNode: String? { candidates.first { selected.contains($0.id) }?.source_node_id }
    private var executionCandidates: [String] {
        return Array(Set(candidates.filter { $0.source_node_id == selectedNode }.compactMap(\.source_agent_id))).sorted()
    }
    private func create() async {
        let sources = candidates.filter { selected.contains($0.id) }
        guard Set(sources.compactMap(\.source_node_id)).count == 1 else { error = L("来源必须属于同一设备。", "Sources must belong to one device."); return }
        struct Source: Encodable, Sendable { let conversation_id: String; let source_agent_id: String }
        struct Body: Encodable, Sendable, IMHTTPBody {
            static let imRequests: Set<IMNativeOperation> = [.chatCreateDistillPrompt]
            let sources: [Source]; let execution_agent_id: String; let target_scope: String
        }
        struct Result: Decodable, Sendable, IMHTTPReply {
            static let imReplies: Set<IMNativeOperation> = [.chatCreateDistillPrompt]
            let conversation: Conversation; let prompt: String
        }
        busy = true; error = nil; defer { busy = false }
        do {
            let nodes: [AgentNode] = try await store.client.get("/im/v1/nodes")
            if let node = nodes.first(where: { $0.id == sources.first?.source_node_id }), node.status == "offline" {
                error = L("来源设备离线，请在设备恢复在线后重试。", "The source device is offline. Reconnect it before trying again.")
                return
            }
            let response: Result = try await store.client.send("/im/v1/conversations/distill-prompt", body: Body(sources: sources.map { Source(conversation_id: $0.id, source_agent_id: $0.source_agent_id!) }, execution_agent_id: execution, target_scope: scope))
            await store.conversationUpdates.loadConversations()
            completed(response.conversation.id, response.prompt)
        } catch let failure as APIError where ["source session binding is unavailable", "source session file is unavailable"].contains(failure.detail) {
            error = L("来源会话暂无可整理的执行记录。请选择已有 Agent 回复的会话，或先在该会话完成一轮对话。", "No execution history is available for this source. Select a conversation with an Agent reply, or complete a turn there first.")
        } catch { self.error = error.localizedDescription }
    }
}
