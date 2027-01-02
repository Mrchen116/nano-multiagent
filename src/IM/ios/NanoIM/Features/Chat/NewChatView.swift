import SwiftUI

/// Keep an untouched picker distinct from a deliberate choice when membership changes.
struct NewGroupVisibility {
    let hasPrivateAgent: Bool
    let hasProjectAgent: Bool
    var isLocked: Bool { hasPrivateAgent || hasProjectAgent }
    let displayed: String
    let requested: String?

    init(contacts: [Contact], user: AuthUser, choice: String?) {
        hasPrivateAgent = contacts.contains { $0.kind == "agent" && $0.collaboration_scope == "owner_only" }
        hasProjectAgent = contacts.contains { $0.kind == "agent" && $0.collaboration_scope == "project" }
        let personal = !contacts.isEmpty && contacts.allSatisfy { contact in
            if contact.kind == "human" { return contact.user_id == user.id }
            if let owner = contact.owner_id { return owner == user.owner_id }
            return contact.owner_user_id == user.id
        }
        requested = hasPrivateAgent || hasProjectAgent ? "private" : choice
        displayed = requested ?? (personal ? "private" : "public")
    }
}

struct NewChatView: View {
    let client: IMClient
    let user: AuthUser
    let completed: (Conversation) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var directory = ContactDirectoryPages()
    @State private var selectedContacts: [Contact] = []
    @State private var group = false
    @State private var visibilityChoice: String?
    @State private var title = ""
    @State private var search = ""
    @State private var error: String?
    @State private var busy = false
    @State private var confirmCrossGroupShare = false
    private var filtered: [Contact] {
        directory.items.filter { $0.user_id != user.id }
            .sorted { $0.display_name.localizedStandardCompare($1.display_name) == .orderedAscending }
    }
    private var visibility: NewGroupVisibility {
        NewGroupVisibility(contacts: selectedContacts, user: user, choice: visibilityChoice)
    }
    private var hasHumanSelected: Bool { selectedContacts.contains { $0.kind != "agent" } }
    private var groupNamePlaceholder: String {
        UnnamedGroupTitle.preview(
            creatorName: user.display_name,
            selectedNames: selectedContacts.map(\.display_name)
        ) ?? L("群名称（可选）", "Group name (optional)")
    }

    var body: some View {
        NavigationStack {
            List {
                Picker(L("聊天类型", "Conversation type"), selection: $group) {
                    Text(L("私聊", "Direct")).tag(false)
                    Text(L("群聊", "Group")).tag(true)
                }.pickerStyle(.segmented)
                    .listRowSeparator(.hidden)
                    .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 4, trailing: 16))

                if group {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack(spacing: 8) {
                            Image(systemName: "person.2.fill").foregroundStyle(Color("GroupAvatarInk"))
                            TextField(groupNamePlaceholder, text: $title).font(.headline)
                            Picker(L("可见范围", "Visibility"), selection: Binding(get: { visibility.displayed }, set: { visibilityChoice = $0 })) {
                                Text(L("公开", "Public")).tag("public")
                                Text(L("私密", "Private")).tag("private")
                            }
                            .pickerStyle(.segmented)
                            .frame(width: 138)
                            .disabled(visibility.isLocked)
                        }
                        if visibility.hasPrivateAgent {
                            Text(L("已选私有助手，群聊仅你与名下助手可参与，固定为私密群。", "Groups with a private assistant stay private for you and your own assistants only."))
                                .font(.caption2).foregroundStyle(NanoTheme.muted)
                        } else if visibility.hasProjectAgent {
                            Text(L("已选项目级助手，群聊固定为私密群；同群同事可与该助手私聊并查看其工作记录。", "Groups with a project assistant stay private; group members can message the assistant directly and view its Work."))
                                .font(.caption2).foregroundStyle(NanoTheme.muted)
                        }
                        if !selectedContacts.isEmpty {
                            SelectedChatContacts(contacts: selectedContacts) { contact in selectedContacts.removeAll { $0.id == contact.id } }
                        }
                    }.padding(12)
                        .background(Color("GroupAvatar").opacity(0.50), in: RoundedRectangle(cornerRadius: 14))
                        .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 6, trailing: 16))
                        .listRowSeparator(.hidden)
                }

                if let error { ErrorNotice(message: error).listRowSeparator(.hidden) }
                if let failure = directory.error {
                    ErrorNotice(message: failure).listRowSeparator(.hidden)
                    Button(L("重试", "Retry")) { Task { await directory.reload(client, kind: nil, search: search) } }
                        .buttonStyle(.crewdenSecondary)
                        .listRowSeparator(.hidden)
                }
                if directory.loading && directory.items.isEmpty { ProgressView(L("正在加载联系人…", "Loading contacts…")).listRowSeparator(.hidden) }
                if !directory.loading && filtered.isEmpty && directory.error == nil && directory.nextCursor == nil {
                    Text(search.isEmpty ? L("暂无联系人", "No contacts") : L("没有匹配的联系人", "No matching contacts")).foregroundStyle(.secondary).listRowSeparator(.hidden)
                }
                if !directory.loading, directory.error == nil, directory.nextCursor == nil {
                    if filtered.isEmpty && !search.isEmpty {
                        Button(L("清空搜索", "Clear search")) { search = "" }
                    }
                    if !group && user.accountEnabled && !user.owned_node_ids.isEmpty && !filtered.contains(where: { $0.kind == "agent" }) {
                        NavigationLink {
                            AgentCreateView(client: client, selectChat: completed)
                        } label: {
                            Label(L("新建助手", "New assistant"), systemImage: "person.crop.circle.badge.plus")
                        }
                    }
                }
                let visible = filtered
                contactSection(visible.filter { $0.kind != "agent" }, title: L("同事", "People"))
                contactSection(visible.filter { $0.kind == "agent" }, title: L("助手", "Assistants"))
                if directory.nextCursor != nil {
                    Button(L("更多联系人", "More contacts")) { Task { await directory.more(client, kind: nil) } }
                        .buttonStyle(.crewdenSecondary)
                        .disabled(directory.loading)
                        .listRowSeparator(.hidden)
                }
            }
            .contactDirectory(directory, client: client, search: search)
            .onReceive(NotificationCenter.default.publisher(for: .crewdenContactsInvalidated)) { note in
                guard note.object as? IMClient === client else { return }
                selectedContacts = note.contactDelta?.updateExisting(selectedContacts) ?? []
            }
            .onReceive(NotificationCenter.default.publisher(for: UserProfileUpdate.notification)) { note in
                guard note.object as? IMClient === client, let update = note.userInfo?["update"] as? UserProfileUpdate else { return }
                for index in selectedContacts.indices { update.apply(to: &selectedContacts[index]) }
            }
            .refreshable { await directory.reload(client, kind: nil, search: search) }
            .listStyle(.plain).scrollContentBackground(.hidden).background(NanoTheme.surface)
            .scrollDismissesKeyboard(.interactively).disabled(busy)
            .navigationTitle(L("新建聊天", "New conversation")).navigationBarTitleDisplayMode(.inline)
            .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: L("搜索联系人", "Search contacts"))
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if search.isEmpty {
                    NavigationLink { PublicGroupsView(client: client, completed: completed) } label: {
                        Label(L("发现公开群", "Discover public groups"), systemImage: "person.2.badge.plus")
                            .font(.subheadline.weight(.medium)).frame(maxWidth: .infinity, minHeight: 46)
                    }.buttonStyle(.plain).foregroundStyle(NanoTheme.accent).background(.bar).disabled(busy)
                }
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(L("取消", "Cancel")) { dismiss() }.disabled(busy) }
                if group {
                    ToolbarItem(placement: .confirmationAction) {
                        Button(L("创建", "Create")) { Task { await create(with: selectedContacts) } }
                            .disabled(busy || selectedContacts.isEmpty)
                    }
                }
            }.interactiveDismissDisabled(busy)
            .confirmationDialog(L("跨私密群共享项目上下文确认", "Confirm sharing project context across private groups?"), isPresented: $confirmCrossGroupShare, titleVisibility: .visible) {
                Button(L("继续创建", "Continue")) { Task { await create(with: selectedContacts, confirmProjectContextShare: true) } }
            } message: {
                Text(L("全局项目级助手跨会话共享记忆与工作区，加入成员不完全一致的多个私密群可能使不同群的项目背景互通，是否继续？", "Global project assistants share memory and workspace across sessions. Adding one to private groups with different member sets may share project context across groups. Continue?"))
            }
        }
    }

    @ViewBuilder private func contactSection(_ members: [Contact], title: String) -> some View {
        if !members.isEmpty {
            Section {
                ForEach(members) { contact in
                    let isSelected = selectedContacts.contains { $0.id == contact.id }
                    let incompatible = group && !isSelected && ((contact.kind != "agent" && visibility.hasPrivateAgent) || (contact.kind == "agent" && contact.collaboration_scope == "owner_only" && hasHumanSelected))
                    ChatContactRow(contact: contact, selected: group ? isSelected : nil, disabledReason: incompatible ? (contact.kind != "agent" ? L("已选私有助手，暂不可与外部同事同群", "Unavailable while a private assistant is selected") : L("已选外部同事，暂不可加入私有助手", "Unavailable while a teammate is selected")) : nil) {
                        guard !incompatible else { return }
                        if !group { Task { await create(with: [contact]) } }
                        else if isSelected { selectedContacts.removeAll { $0.id == contact.id } }
                        else { selectedContacts.append(contact) }
                    }.disabled(incompatible).opacity(incompatible ? 0.55 : 1)
                }
            } header: {
                Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(NanoTheme.muted).textCase(nil)
            }
        }
    }
    private func create(with selected: [Contact], confirmProjectContextShare: Bool = false) async {
        guard !busy, !selected.isEmpty else { return }
        busy = true; error = nil; defer { busy = false }
        let requestTitle = UnnamedGroupTitle.requestTitle(
            rawTitle: title,
            isGroup: group,
            directFallback: selected.first?.display_name ?? ""
        )
        do { let chat = try await client.createConversation(title: requestTitle, type: group ? "group" : "direct", participants: selected.map(\.actor), userID: user.id, visibility: group ? visibility.requested : nil, confirmProjectContextShare: confirmProjectContextShare); completed(chat) }
        catch {
            if (error as? APIError)?.code == "project_agent_cross_group_confirmation_required" {
                confirmCrossGroupShare = true
            } else {
                self.error = error.localizedDescription
            }
        }
    }
}

extension Contact {
    func matchesConversationSearch(_ query: String) -> Bool {
        query.isEmpty || [display_name, agent_id, user_id, node_name, owner_display_name].compactMap { $0 }
            .contains { $0.localizedCaseInsensitiveContains(query) }
    }
}

struct ChatContactRow: View {
    let contact: Contact
    let selected: Bool?
    var disabledReason: String? = nil
    let choose: () -> Void
    private var assistantRole: String {
        let role = contact.role == "personal" ? L("个人助手", "Personal assistant") : L("助手", "Assistant")
        let base: String
        if let owner = contact.owner_display_name, !owner.isEmpty {
            base = L("\(owner) 的\(role)", "\(role) for \(owner)")
        } else {
            base = role
        }
        if contact.collaboration_scope == "owner_only" { return base + " · " + L("私有", "Private") }
        if contact.collaboration_scope == "project" { return base + " · " + L("项目级", "Project") }
        return base
    }
    var body: some View {
        Button(action: choose) {
            HStack(spacing: 12) {
                AvatarView(
                    id: .contact(contact),
                    size: 40,
                    presence: contact.kind == "agent" ? contact.avatarDotStatus : (contact.status == "online" ? .online : nil)
                )
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        Text(contact.display_name).font(.body.weight(.medium)).foregroundStyle(NanoTheme.ink)
                        if contact.kind == "agent", contact.displayStatus == .disabled {
                            CrewdenStatusPill(text: L("已停用", "Disabled"), tone: .neutral)
                        }
                    }
                    if let disabledReason { Text(disabledReason).font(.caption).foregroundStyle(NanoTheme.muted) }
                    else if contact.kind == "agent" { Text(assistantRole).font(.caption).foregroundStyle(NanoTheme.muted) }
                }
                Spacer(minLength: 4)
                if let selected {
                    Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                        .font(.title3).foregroundStyle(selected ? NanoTheme.accent : NanoTheme.muted)
                }
            }.padding(.vertical, 3).contentShape(Rectangle())
        }.buttonStyle(.plain)
            .accessibilityAddTraits(selected == true ? .isSelected : [])
            .listRowSeparator(.hidden)
    }
}

struct SelectedChatContacts: View {
    let contacts: [Contact]
    let remove: (Contact) -> Void
    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(contacts) { contact in
                    Button { remove(contact) } label: {
                        HStack(spacing: 5) {
                            Text(contact.display_name).font(.caption.weight(.medium))
                            Image(systemName: "xmark").font(.caption2)
                        }.padding(.horizontal, 10).padding(.vertical, 7)
                            .background(NanoTheme.surface, in: Capsule())
                    }.buttonStyle(.plain).accessibilityLabel(L("取消选择\(contact.display_name)", "Deselect \(contact.display_name)"))
                }
            }
        }
    }
}
