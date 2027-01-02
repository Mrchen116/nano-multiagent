import SwiftUI

struct ChatInfoView: View {
    @Bindable var store: ChatStore
    let conversationID: String
    var personalConversationID: String? = nil
    let openChat: (String) -> Void
    let openInbox: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var chat: Conversation?
    @State private var title = ""
    @State private var directory = ContactDirectoryPages(allPages: true)
    private var contacts: [Contact] { directory.items }
    @State private var selected: Set<String> = []
    @State private var addingMembers = false
    @State private var memberSearch = ""
    @State private var error: String?
    @State private var renameError: String?
    @State private var memberError: String?
    @State private var personal: NativePersonalAgentState.Binding?
    @State private var personalLoaded = false
    @State private var busy = false
    @State private var confirmDelete = false
    @State private var confirmExitGroup = false
    @State private var confirmCrossGroupShare = false
    @State private var remove: ActorRef?
    @State private var editingName = false
    @State private var showingMembers = false
    @State private var rosterQuery = ""
    @State private var work = ChatWorkNavigation()
    @State private var card: ChatCardTarget?
    @State private var peer: Contact?
    @State private var pendingMemberTap: ActorRef?
    private var dirtyTitle: Bool { chat != nil && title != chat?.title }
    private var syncedStoreTitle: String? {
        if let listed = store.inbox.conversations.first(where: { $0.id == conversationID })?.title {
            return listed
        }
        if store.inbox.inspectedConversation?.id == conversationID {
            return store.inbox.inspectedConversation?.title
        }
        return nil
    }
    private var groupHasPrivateAgent: Bool {
        guard let chat, chat.type == "group" else { return false }
        return chat.participants.contains { actor in
            actor.type == "agent" && contacts.contains { $0.agent_id == actor.id && $0.collaboration_scope == "owner_only" }
        }
    }
    private var groupHasForeignProjectAgent: Bool {
        guard let chat, chat.type == "group" else { return false }
        return chat.participants.contains { actor in
            actor.type == "agent" && contacts.contains {
                $0.agent_id == actor.id && $0.collaboration_scope == "project" && $0.owner_id != store.user.id && $0.owner_id != store.user.owner_id
            }
        }
    }
    private var groupHasExternalOrPublic: Bool {
        guard let chat, chat.type == "group" else { return false }
        if chat.visibility == "public" { return true }
        return chat.participants.contains { actor in
            if actor.type == "system" { return false }
            if actor.type == "user" { return (actor.user_id ?? actor.id) != store.user.id }
            return !contacts.contains { $0.agent_id == actor.id && ($0.owner_id == store.user.id || $0.owner_id == store.user.owner_id) }
        }
    }
    private var availableContacts: [Contact] {
        contacts.filter { item in
            if item.user_id == store.user.id { return false }
            if chat?.participants.contains(where: { ($0.user_id ?? $0.id) == item.user_id || ($0.type == "agent" && $0.id == item.agent_id) }) == true { return false }
            if item.kind != "agent" { return !groupHasPrivateAgent && !groupHasForeignProjectAgent && item.matchesConversationSearch(memberSearch) }
            guard item.owner_id == store.user.id || item.owner_id == store.user.owner_id else { return false }
            if item.collaboration_scope == "owner_only" && groupHasExternalOrPublic { return false }
            if item.collaboration_scope == "project" && chat?.visibility == "public" { return false }
            return item.matchesConversationSearch(memberSearch)
        }.sorted { $0.display_name.localizedStandardCompare($1.display_name) == .orderedAscending }
    }
    private func canManageMembers(_ chat: Conversation) -> Bool {
        chat.type == "group" && chat.creator_id == store.user.id && chat.can_write != false && chat.is_observer != true
    }
    static func canRemoveFromList(
        chat: Conversation,
        personalBindingConversationID: String?,
        knownPersonalConversationID: String?,
        personalLoaded: Bool
    ) -> Bool {
        guard chat.type != "group", chat.is_hidden != true else { return false }
        if personalBindingConversationID == chat.id || (!personalLoaded && knownPersonalConversationID == chat.id) {
            return false
        }
        // Prevent active PA remove button flicker while the personal-agent binding request is in flight.
        if !personalLoaded
            && chat.is_observer != true
            && chat.participants.contains(where: { $0.role == "personal" && $0.is_deleted != true }) {
            return false
        }
        return true
    }
    var body: some View {
        ScrollView {
            if let chat {
                VStack(alignment: .leading, spacing: 24) {
                    if chat.type == "group" || chat.is_observer == true {
                        identityHeader(chat)
                        membersPreview(chat)
                    } else {
                        Button { showingMembers = true } label: {
                            HStack(spacing: 8) {
                                identityHeader(chat)
                                Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(NanoTheme.muted)
                            }.contentShape(Rectangle())
                        }.accessibilityHint(L("查看会话成员", "View conversation participants"))
                    }
                    if let personal, personal.conversation_id == chat.id {
                        NavigationLink { PersonalAgentManagementView(client: store.client, agentID: personal.agent_id) } label: {
                            CrewdenDestination(title: L("个人助手设置", "Personal assistant settings"), symbol: "slider.horizontal.3")
                        }
                    }
                    if chat.type == "group" && chat.is_observer != true && chat.external_source == nil {
                        NavigationLink { ConversationTasksView(client: store.client, conversationID: conversationID, onReference: { id, payload, threadRootID in
                            store.prepareTaskReference(conversationID: id, taskReference: payload, threadRootID: threadRootID)
                            openChat(id)
                        }) } label: {
                            CrewdenDestination(title: L("群任务", "Group tasks"), symbol: "checklist")
                                .padding(.horizontal, 16)
                                .background(Color("GroupAvatar").opacity(0.68), in: RoundedRectangle(cornerRadius: 14))
                        }
                    }
                    if chat.is_observer != true && chat.is_member != false {
                        let preferences = store.inbox.conversations.first { $0.id == chat.id } ?? chat
                        VStack(spacing: 0) {
                            if chat.is_hidden != true {
                                Toggle(isOn: Binding(get: { preferences.is_pinned }, set: { mutate(["is_pinned": .bool($0)]) })) {
                                    Label(L("置顶聊天", "Pin chat"), systemImage: "pin")
                                }.tint(NanoTheme.toggleOn).padding(.vertical, 11)
                                Divider()
                            }
                            Toggle(isOn: Binding(get: { preferences.is_muted }, set: { mutate(["is_muted": .bool($0)]) })) {
                                Label(L("消息免打扰", "Mute notifications"), systemImage: "bell.slash")
                            }.tint(NanoTheme.toggleOn).padding(.vertical, 11)
                        }.disabled((chat.can_write == false && !["agent_private", "agent_project_restricted"].contains(chat.write_blocked_reason ?? "")) || busy)
                    }
                    if Self.canRemoveFromList(
                        chat: chat,
                        personalBindingConversationID: personal?.conversation_id,
                        knownPersonalConversationID: personalConversationID,
                        personalLoaded: personalLoaded
                    ) {
                        Button(role: .destructive) {
                            Task { await hideChat() }
                        } label: {
                            HStack(spacing: 8) {
                                Image(systemName: "eye.slash")
                                Text(store.connection.isOnline
                                     ? L("移出列表", "Remove from list")
                                     : L("移出列表（离线）", "Remove from list (Offline)"))
                                    .fontWeight(.semibold)
                            }
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 13)
                            .foregroundStyle(NanoTheme.dangerText)
                            .background(NanoTheme.dangerText.opacity(0.10), in: RoundedRectangle(cornerRadius: 14))
                        }
                        .disabled(busy || !store.connection.isOnline)
                        .accessibilityIdentifier("chat.info.removeFromList")
                    }
                    if let error { ErrorNotice(message: error) }
                }.padding(.horizontal, 22).padding(.vertical, 16)
            } else if let error {
                VStack(spacing: 12) {
                    ErrorNotice(message: error)
                    Button(L("重试", "Retry")) { Task { await load() } }
                        .buttonStyle(.crewdenSecondary)
                }
                .padding(22)
            } else {
                ProgressView()
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 48)
            }
        }.background(NanoTheme.surface).foregroundStyle(NanoTheme.ink).buttonStyle(.plain)
        .navigationTitle(L("聊天详情", "Conversation details")).navigationBarTitleDisplayMode(.inline).toolbar(.hidden, for: .tabBar)
        .toolbar {
            if let chat, chat.is_observer != true, chat.can_write != false {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Button(L("修改名称", "Rename"), systemImage: "pencil") { title = chat.title; editingName = true }
                        if chat.can_change_visibility == true && chat.type == "group" {
                            Picker(L("可见范围", "Visibility"), selection: Binding(get: { chat.visibility ?? "private" }, set: { mutate(["visibility": .string($0)]) })) {
                                Text(L("公开群", "Public group")).tag("public")
                                Text(L("私密群", "Private group")).tag("private")
                            }
                        }
                        if canManageMembers(chat) {
                            Button(L("管理成员", "Manage members"), systemImage: "person.2") { showingMembers = true }
                            Button(L("解散群聊", "Dissolve group"), role: .destructive) { confirmDelete = true }
                        } else if chat.type == "group" && chat.is_member == true && chat.creator_id != store.user.id {
                            Button(L("退出群聊", "Leave group"), role: .destructive) { confirmExitGroup = true }
                        }
                    } label: { Image(systemName: "ellipsis") }.disabled(busy).accessibilityLabel(L("更多聊天选项", "More chat options"))
                }
            }
        }
        .sheet(isPresented: $editingName, onDismiss: {
            if let synced = syncedStoreTitle, !synced.isEmpty, chat?.title != synced {
                chat?.title = synced
            }
            title = chat?.title ?? ""
            renameError = nil
        }) {
            NavigationStack {
                CrewdenFormPage {
                    CrewdenSection(L("名称", "Name")) {
                        CrewdenFieldRow(label: L("聊天名称", "Conversation name"), prompt: L("名称", "Name"), text: $title, accessibilityLabel: L("名称", "Name"))
                    }
                    CrewdenFeedbackBanner(error: renameError)
                }
                .navigationTitle(L("修改名称", "Rename")).navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button(L("取消", "Cancel")) { editingName = false }.disabled(busy) }
                    ToolbarItem(placement: .confirmationAction) {
                        Button(L("保存", "Save")) {
                            renameError = nil
                            mutate(["title": .string(title.trimmingCharacters(in: .whitespacesAndNewlines))], isRename: true)
                        }
                            .disabled(busy || !dirtyTitle || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }
            }.presentationDetents([.medium, .large]).interactiveDismissDisabled(dirtyTitle || busy)
        }
        .sheet(isPresented: $showingMembers, onDismiss: {
            rosterQuery = ""; memberError = nil
            if let tapped = pendingMemberTap {
                pendingMemberTap = nil
                openMemberIdentity(tapped)
            }
        }) {
            if let chat {
                NavigationStack {
                    List {
                        if let memberError { ErrorNotice(message: memberError).listRowSeparator(.hidden) }
                        let members = chat.participants.filter { actor in
                            rosterQuery.isEmpty || (actor.display_name ?? actor.id).localizedCaseInsensitiveContains(rosterQuery)
                                || actor.id.localizedCaseInsensitiveContains(rosterQuery)
                        }
                        if members.isEmpty { Text(L("没有匹配的成员", "No matching members")).foregroundStyle(.secondary) }
                        ForEach(members, id: \.self) { actor in
                            HStack(spacing: 12) {
                                Button {
                                    pendingMemberTap = actor
                                    showingMembers = false
                                } label: {
                                    HStack(spacing: 12) {
                                        portrait(actor, size: 42)
                                        VStack(alignment: .leading, spacing: 4) {
                                            Text(actor.display_name ?? actor.id).font(.body.weight(.medium)).foregroundStyle(NanoTheme.ink)
                                            Text(memberRole(actor, chat: chat)).font(.caption).foregroundStyle(NanoTheme.muted)
                                        }
                                        Spacer()
                                        if actor.type != "system" && actor.avatar_id?.hasPrefix("external:") != true {
                                            Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).foregroundStyle(NanoTheme.muted)
                                        }
                                    }
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .disabled(actor.type == "system" || actor.avatar_id?.hasPrefix("external:") == true)
                                if canManageMembers(chat), let userID = actor.user_id, userID != store.user.id {
                                    Menu {
                                        Button(L("移除", "Remove"), systemImage: "person.crop.circle.badge.minus", role: .destructive) { remove = actor }
                                    } label: {
                                        Image(systemName: "ellipsis").frame(width: 38, height: 44)
                                    }.disabled(busy).accessibilityLabel(L("管理\(actor.display_name ?? actor.id)", "Manage \(actor.display_name ?? actor.id)"))
                                }
                            }.listRowSeparator(.hidden)
                        }
                    }.listStyle(.plain)
                        .searchable(text: $rosterQuery, placement: .navigationBarDrawer(displayMode: .always), prompt: L("搜索成员", "Search members"))
                        .navigationTitle(chat.type == "group" ? L("群成员", "Members") : L("会话成员", "Participants")).navigationBarTitleDisplayMode(.inline)
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button(L("完成", "Done")) { showingMembers = false } } }
                    .confirmationDialog(L("移除此成员？", "Remove this member?"), isPresented: Binding(get: { remove != nil }, set: { if !$0 { remove = nil } }), presenting: remove) { actor in
                        Button(L("移除", "Remove"), role: .destructive) { Task { await removeMember(actor) } }
                    }
                }
            }
        }
            .contactDirectory(directory, client: store.client, search: "")
            .onReceive(NotificationCenter.default.publisher(for: .crewdenContactStatus)) { note in
                guard note.object as? IMClient === store.client,
                      let data = note.userInfo?["data"] as? JSONValue,
                      let agentID = data["agent_id"].stringValue else { return }
                if personal?.agent_id == agentID, data["runtime_unavailable"] != .null {
                    Task { await load() }
                }
            }
            .modifier(ChatWorkDestinations(navigation: work, store: store, conversation: chat, openChat: openChat))
            .modifier(ConversationContacts(store: store, conversation: chat, openChat: openChat, card: $card, peer: $peer))
            .onChange(of: syncedStoreTitle) { _, nextTitle in
                guard let nextTitle, !nextTitle.isEmpty, var current = chat, current.title != nextTitle else { return }
                current.title = nextTitle
                chat = current
                if !editingName { title = nextTitle }
            }
            .task { await load() }
            .sheet(isPresented: $addingMembers, onDismiss: { selected = []; memberSearch = ""; memberError = nil }) {
                NavigationStack {
                    List {
                        if let memberError { ErrorNotice(message: memberError).listRowSeparator(.hidden) }
                        if let contactsError = directory.error {
                            ErrorNotice(message: contactsError).listRowSeparator(.hidden)
                            Button(L("重试", "Retry")) { Task { await directory.reload(store.client, kind: nil, search: "") } }
                                .buttonStyle(.crewdenSecondary)
                                .listRowSeparator(.hidden)
                        } else if directory.loading { ProgressView().listRowSeparator(.hidden) }
                        if groupHasPrivateAgent {
                            Text(L("包含私有助手，不可添加其他团队成员。", "Contains a private assistant: external teammates cannot be added."))
                                .font(.caption).foregroundStyle(NanoTheme.muted)
                        } else if groupHasForeignProjectAgent {
                            Text(L("包含他人管理的项目级助手，仅该助手主人可邀请新的外部同事入群。", "Contains a project assistant owned by another member: only its owner can invite external teammates."))
                                .font(.caption).foregroundStyle(NanoTheme.muted)
                        }
                        let chosen = contacts.filter { selected.contains($0.id) }
                        if !chosen.isEmpty {
                            SelectedChatContacts(contacts: chosen) { selected.remove($0.id) }
                                .padding(.vertical, 2).listRowSeparator(.hidden)
                        }
                        ForEach(availableContacts) { contact in
                            ChatContactRow(contact: contact, selected: selected.contains(contact.id)) {
                                if selected.contains(contact.id) { selected.remove(contact.id) }
                                else { selected.insert(contact.id) }
                            }
                        }
                        if !directory.loading && directory.error == nil && availableContacts.isEmpty { Text(memberSearch.isEmpty ? L("没有可添加的成员", "No members to add") : L("没有匹配的成员", "No matching members")).foregroundStyle(.secondary) }
                    }.disabled(busy)
                        .onChange(of: contacts) { _, rows in selected.formIntersection(rows.map(\.id)) }
                        .nanoList().navigationTitle(L("添加成员", "Add members"))
                        .searchable(text: $memberSearch, prompt: L("搜索名称、ID 或设备", "Search name, ID, or device"))
                        .toolbar {
                            ToolbarItem(placement: .cancellationAction) { Button(L("取消", "Cancel")) { addingMembers = false }.disabled(busy) }
                            ToolbarItem(placement: .confirmationAction) { Button(L("添加", "Add") + (selected.isEmpty ? "" : " (\(selected.count))")) { Task { await addMember() } }.disabled(selected.isEmpty || busy) }
                        }.interactiveDismissDisabled(busy)
                        .confirmationDialog(L("跨私密群共享项目上下文确认", "Confirm sharing project context across private groups?"), isPresented: $confirmCrossGroupShare, titleVisibility: .visible) {
                            Button(L("继续加入", "Continue")) { Task { await addMember(confirmProjectContextShare: true) } }
                        } message: {
                            Text(L("全局项目级助手跨会话共享记忆与工作区，加入成员不完全一致的多个私密群可能使不同群的项目背景互通，是否继续？", "Global project assistants share memory and workspace across sessions. Adding one to private groups with different member sets may share project context across groups. Continue?"))
                        }
                }
            }
            .confirmationDialog(L("退出此群聊？", "Leave this group?"), isPresented: $confirmExitGroup, titleVisibility: .visible) {
                Button(L("退出群聊", "Leave group"), role: .destructive) { Task { await leaveGroup() } }
            }
            .confirmationDialog(L("解散此群聊？", "Dissolve this group?"), isPresented: $confirmDelete, titleVisibility: .visible) {
                Button(L("解散群聊", "Dissolve group"), role: .destructive) { Task { await deleteGroup() } }
            } message: { Text(L("未完成任务会关闭，已完成结果与聊天历史保留，只读查看。", "Unfinished tasks close. Completed results and conversation history remain read-only.")) }
    }
    private func portrait(_ actor: ActorRef, size: CGFloat) -> some View {
        let presence: AgentPresenceDot? = {
            guard actor.type == "agent", actor.is_deleted != true else { return nil }
            if let contact = resolvedContact(for: actor) {
                return contact.avatarDotStatus
            }
            return store.directory.agentAvatarDot(for: actor.id)
        }()
        return AvatarView(id: .actor(actor), size: size, presence: presence)
    }

    private func identityHeader(_ chat: Conversation) -> some View {
        let isGroup = chat.type == "group"
        let peer = chat.participants.first { ($0.user_id ?? $0.id) != store.user.id }
        return HStack(alignment: .center, spacing: 16) {
            if isGroup {
                AvatarView(id: .group(chat.id), size: 64)
            } else if chat.is_observer == true || chat.direct_kind == "agent-agent" {
                AvatarView(id: .conversation(chat, selfID: store.user.id), size: 64)
            } else if let peer { portrait(peer, size: 64) }
            VStack(alignment: .leading, spacing: 6) {
                Text(chat.title).font(.system(.title2, design: .rounded, weight: .bold)).foregroundStyle(NanoTheme.ink)
                if isGroup {
                    HStack(spacing: 6) {
                        Label(chat.visibility == "public" ? L("公开群", "Public group") : L("私密群", "Private group"),
                              systemImage: chat.visibility == "public" ? "globe" : "lock")
                        if chat.creator_id == store.user.id { Text("·"); Text(L("我是群主", "You own this group")) }
                    }.font(.subheadline).foregroundStyle(NanoTheme.muted)
                } else if chat.is_observer != true, let peer {
                    let name = peer.display_name.flatMap { $0 == chat.title ? nil : $0 }
                    Text([name, memberRole(peer, chat: chat)].compactMap { $0 }.joined(separator: " · "))
                        .font(.subheadline).foregroundStyle(NanoTheme.muted)
                }
                if chat.dissolved_at != nil { Text(L("群聊已解散，可查看历史消息", "Group dissolved. Message history is available.")).font(.callout) }
                else if chat.is_observer == true { Text(L("助手协作会话，只读", "Assistant collaboration, read only")).font(.callout).foregroundStyle(NanoTheme.muted) }
            }
            Spacer(minLength: 0)
        }.padding(.vertical, 4)
    }

    private func resolvedContact(for actor: ActorRef) -> Contact? {
        if actor.type == "agent" {
            return contacts.first { $0.kind == "agent" && $0.agent_id == actor.id }
                ?? store.directory.agentContacts[actor.id]
        }
        let uid = actor.user_id ?? actor.id
        return contacts.first { $0.kind == "human" && $0.user_id == uid }
    }

    private func openMemberIdentity(_ actor: ActorRef) {
        guard actor.type != "system", actor.avatar_id?.hasPrefix("external:") != true else { return }
        if actor.type == "agent",
           let contact = resolvedContact(for: actor),
           contact.offersWork(to: store.user),
           contact.lifecycle_disabled != true {
            work.activity = contact
            return
        }
        card = ChatCardTarget(actor: actor)
    }

    private func memberRole(_ actor: ActorRef, chat: Conversation) -> String {
        let id = actor.user_id ?? actor.id
        let contact = resolvedContact(for: actor)
        if actor.type == "agent" {
            if actor.is_deleted == true {
                return agentDisplayStatusLabel(.deleted)
            }
            if let contact {
                let status = agentDisplayStatusLabel(contact.displayStatus)
                let owner = contact.agentOwnershipSubtitle(for: store.user)
                return "\(status) · \(owner)"
            }
            let roleFallback = personal?.agent_id == actor.id
                ? L("我的个人助手", "My personal assistant")
                : (actor.role == "personal" ? L("个人助手", "Personal assistant") : L("数字员工", "Agent"))
            if let status = store.directory.agentDisplayStatus(for: actor.id) {
                return "\(agentDisplayStatusLabel(status)) · \(roleFallback)"
            }
            return roleFallback
        }
        let handle = contact?.username.flatMap { $0.isEmpty ? nil : "@\($0)" }
        if chat.type == "group", id == chat.creator_id {
            let role = id == store.user.id ? L("我 · 群主", "You · Group owner") : L("群主", "Group owner")
            return [handle, role].compactMap { $0 }.joined(separator: " · ")
        }
        if id == store.user.id {
            return [handle, L("我", "You")].compactMap { $0 }.joined(separator: " · ")
        }
        return handle ?? L("同事", "Person")
    }

    private func membersPreview(_ chat: Conversation) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Button { showingMembers = true } label: {
                HStack {
                    Text(L("成员", "Members")).font(.headline)
                    Spacer()
                    Text(L("\(chat.participants.count) 位成员", "\(chat.participants.count) members"))
                        .foregroundStyle(NanoTheme.muted).font(.subheadline)
                    Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(NanoTheme.muted)
                }.contentShape(Rectangle()).frame(minHeight: 36)
            }.accessibilityLabel(L("查看全部成员", "View all members"))
                .accessibilityValue(L("\(chat.participants.count) 位成员", "\(chat.participants.count) members"))
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(alignment: .top, spacing: 9) {
                    if canManageMembers(chat) {
                        Button { addingMembers = true } label: {
                            VStack(spacing: 6) {
                                Image(systemName: "plus").font(.title3.weight(.medium)).frame(width: 44, height: 44)
                                    .background(NanoTheme.softAccent, in: Circle())
                                Text(L("邀请", "Invite")).font(.caption)
                            }.frame(width: 54).foregroundStyle(NanoTheme.accent)
                        }.disabled(busy).accessibilityLabel(L("添加成员", "Add members"))
                    }
                    ForEach(chat.participants.prefix(7), id: \.self) { actor in
                        Button { openMemberIdentity(actor) } label: {
                            VStack(spacing: 6) {
                                portrait(actor, size: 44)
                                Text(actor.display_name ?? actor.id).font(.caption).lineLimit(1)
                            }.frame(width: 54).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(actor.type == "system" || actor.avatar_id?.hasPrefix("external:") == true)
                        .accessibilityElement(children: .combine)
                    }
                }
            }
        }
    }

    private func load() async {
        let unsavedTitle = dirtyTitle ? title : nil
        do { let value: Conversation = try await store.client.get("/im/v1/conversations/\(conversationID.pathComponent)"); chat = value; title = unsavedTitle ?? value.title; error = nil
            if value.peerAgent?.role == "personal" {
                let state: NativePersonalAgentState = try await store.client.get("/im/v1/personal-agent")
                personal = state.binding?.conversation_id == value.id ? state.binding : nil
            } else { personal = nil }
            personalLoaded = true
        }
        catch { self.error = error.localizedDescription }
    }
    private func mutate(_ patch: [String: JSONValue], isRename: Bool = false) {
        Task { busy = true; defer { busy = false }
            do {
                if let name = patch["title"]?.stringValue, chat?.peerAgent?.role == "personal" {
                    let state: NativePersonalAgentState = try await store.client.get("/im/v1/personal-agent")
                    if state.binding?.conversation_id == conversationID {
                        let _: NativePersonalAgentState = try await store.client.send("/im/v1/personal-agent", method: "PATCH", body: ["display_name": name])
                        editingName = false
                        title = chat?.title ?? ""
                        await load()
                        await store.conversationUpdates.loadConversations()
                        return
                    }
                }
                let value: Conversation = try await store.client.send("/im/v1/conversations/\(conversationID.pathComponent)", method: "PATCH", body: patch)
                chat = value; if patch["title"] != nil { title = value.title; editingName = false }; error = nil; renameError = nil; await store.conversationUpdates.loadConversations()
            }
            catch {
                if isRename { renameError = error.localizedDescription }
                else { self.error = error.localizedDescription }
            }
        }
    }
    private func addMember(confirmProjectContextShare: Bool = false) async {
        let members = contacts.filter { selected.contains($0.id) }
        guard !members.isEmpty else { return }
        struct Body: Encodable, Sendable, IMHTTPBody {
            static let imRequests: Set<IMNativeOperation> = [.chatAddParticipants]
            let participants: [ActorRef]; let confirm_project_context_share: Bool?
        }
        busy = true; memberError = nil; defer { busy = false }
        do {
            let _: Conversation = try await store.client.send("/im/v1/conversations/\(conversationID.pathComponent)/participants", body: Body(participants: members.map(\.actor), confirm_project_context_share: confirmProjectContextShare ? true : nil))
            selected = []; addingMembers = false; await load()
        } catch {
            if (error as? APIError)?.code == "project_agent_cross_group_confirmation_required" {
                confirmCrossGroupShare = true
            } else {
                memberError = error.localizedDescription
            }
        }
    }
    private func removeMember(_ actor: ActorRef) async {
        guard let userID = actor.user_id else { return }
        busy = true; memberError = nil; defer { busy = false }
        do { let _: EmptyResponse = try await store.client.delete("/im/v1/conversations/\(conversationID.pathComponent)/participants/\(userID.pathComponent)"); remove = nil; await load() }
        catch { memberError = error.localizedDescription }
    }
    private func leaveGroup() async {
        busy = true; defer { busy = false }
        do {
            let _: EmptyResponse = try await store.client.delete("/im/v1/conversations/\(conversationID.pathComponent)/participants/\(store.user.id.pathComponent)")
            await store.conversationUpdates.loadConversations()
            openInbox()
        } catch { self.error = error.localizedDescription }
    }
    private func deleteGroup() async {
        guard !busy else { return }
        busy = true; defer { busy = false }
        do { let _: EmptyResponse = try await store.client.delete("/im/v1/conversations/\(conversationID.pathComponent)"); await store.conversationUpdates.loadConversations(); dismiss() }
        catch { self.error = error.localizedDescription }
    }
    private func hideChat() async {
        guard !busy, store.connection.isOnline else { return }
        busy = true; error = nil; defer { busy = false }
        do {
            try await store.conversationUpdates.hideConversation(conversationID)
            openInbox()
        } catch {
            self.error = L("移出失败，请稍后重试", "Failed to remove. Try again.")
        }
    }
}
