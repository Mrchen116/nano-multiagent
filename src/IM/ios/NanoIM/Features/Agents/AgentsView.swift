import SwiftUI

/// Discover team Agents without loading another owner's management configuration.
struct AgentsView: View {
    let client: IMClient
    let user: AuthUser
    let onOpenChat: @MainActor (String) -> Void
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var directory = ContactDirectoryPages()
    @State private var personal: NativePersonalAgentState?
    @State private var personalError: String?
    @State private var personalRead = UUID()
    @State private var search = ""
    @State private var creating = false
    @State private var openingChatAgentID: String?
    @State private var quickChatError: String?
    private var binding: NativePersonalAgentState.Binding? {
        personal?.creation == nil && personal?.binding?.status == "active" ? personal?.binding : nil
    }
    private var regular: [Contact] { directory.items.filter { $0.agent_id != binding?.agent_id } }
    private var personalMatches: Bool {
        guard let binding else { return false }
        return directory.items.contains { $0.agent_id == binding.agent_id } || search.isEmpty || (binding.display_name + binding.agent_id + L("个人助手", "Personal assistant")).localizedCaseInsensitiveContains(search)
    }
    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                NanoSearchField(text: $search, prompt: L("搜索助手", "Search assistants"))
                CrewdenFeedbackBanner(error: directory.error, retryTitle: L("重试", "Retry")) {
                    Task { await load() }
                }
                CrewdenFeedbackBanner(error: quickChatError)
                if directory.loading && directory.items.isEmpty {
                    CrewdenLoadingCard(title: L("正在加载助手…", "Loading assistants…"))
                }
                CrewdenFeedbackBanner(error: personalError, retryTitle: L("重试读取个人助手", "Retry personal assistant")) {
                    Task { await loadPersonal() }
                }
                if let binding, personalMatches { personalEntry(binding) }
                if personal?.creation != nil {
                    CrewdenSection {
                        NavigationLink {
                            PersonalAssistantSetup(client: client, user: user, openChat: onOpenChat)
                        } label: {
                            CrewdenRow(
                                L("个人助手正在设置", "Setting up personal assistant"),
                                subtitle: L("点击查看或继续完成设置。", "Tap to view or resume setup."),
                                symbol: "sparkles",
                                tone: .brand
                            ) {
                                HStack(spacing: 6) {
                                    ProgressView().controlSize(.small).tint(NanoTheme.accent)
                                    Image(systemName: "chevron.right")
                                        .font(.caption.weight(.semibold))
                                        .foregroundStyle(NanoTheme.muted)
                                }
                            }
                        }
                        .buttonStyle(.plain)
                    }
                }
                if !regular.isEmpty {
                    CrewdenSection(L("团队助手", "Team assistants"), trailing: directory.nextCursor == nil ? "\(regular.count)" : "\(regular.count)+") {
                        ForEach(Array(regular.enumerated()), id: \.element.id) { index, contact in
                            if index > 0 { CrewdenDivider(inset: 70) }
                            crewCardRow(contact)
                        }
                    }
                } else if !directory.loading && !personalMatches && directory.error == nil && directory.nextCursor == nil {
                    CrewdenSection(contentPadding: EdgeInsets(top: 18, leading: 16, bottom: 18, trailing: 16)) {
                        VStack(spacing: 10) {
                            CrewdenIconBadge(symbol: search.isEmpty ? "person.2.fill" : "magnifyingglass", tone: .brand, size: 42)
                            Text(search.isEmpty ? L("还没有助手", "No assistants yet") : L("没有找到助手", "No matching assistants"))
                                .font(.headline)
                            Text(search.isEmpty ? L("连接节点后就可以创建你的第一位助手。", "Connect a node to create your first assistant.") : L("试试其他名称、ID 或节点名。", "Try another name, ID, or node name."))
                                .font(.caption)
                                .foregroundStyle(NanoTheme.muted)
                                .multilineTextAlignment(.center)
                            if search.isEmpty {
                                Button { creating = true } label: {
                                    Label(L("新建助手", "New assistant"), systemImage: "plus")
                                }
                                .buttonStyle(.crewdenPrimary)
                                .padding(.top, 2)
                            }
                        }
                        .frame(maxWidth: .infinity)
                    }
                }
                if directory.nextCursor != nil {
                    Button {
                        Task { await directory.more(client, kind: "agent") }
                    } label: {
                        HStack(spacing: 6) {
                            if directory.loading { ProgressView().controlSize(.mini).tint(NanoTheme.accent) }
                            Text(directory.loading ? L("加载中…", "Loading…") : L("更多助手", "More assistants"))
                        }
                    }
                    .buttonStyle(.crewdenSecondaryFull)
                    .disabled(directory.loading)
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 10)
            .padding(.bottom, 24)
        }
        .background(NanoTheme.canvas).foregroundStyle(NanoTheme.ink)
        .scrollDismissesKeyboard(.interactively)
        .nanoRootTitle(L("助手", "Assistants"))
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { creating = true } label: { Image(systemName: "plus") }
                    .buttonStyle(.glassProminent).tint(NanoTheme.accent)
                    .accessibilityLabel(L("新建助手", "New assistant"))
            }
        }
        .sheet(isPresented: $creating, onDismiss: { Task { await load() } }) { NavigationStack { AgentCreateView(client: client) } }
        .refreshable { await load() }
        .contactDirectory(directory, client: client, kind: "agent", search: search)
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            repeat { await loadPersonal(); try? await Task.sleep(for: .seconds(3)) } while !Task.isCancelled
        }
    }

    private func personalEntry(_ assistant: NativePersonalAgentState.Binding) -> some View {
        NavigationLink {
            PersonalAgentManagementView(client: client, agentID: assistant.agent_id)
        } label: {
            HStack(spacing: 12) {
                AvatarView(id: .personal(assistant), size: 46)
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        Text(L("我的个人助手", "My personal assistant"))
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(NanoTheme.accent)
                        if let scope = scopeTag(assistant.collaboration_scope) {
                            CrewdenStatusPill(text: scope.title, tone: scope.tone)
                        }
                    }
                    Text(assistant.display_name)
                        .font(.system(.headline, design: .rounded, weight: .bold))
                        .foregroundStyle(NanoTheme.ink)
                        .lineLimit(1)
                    Text(L("管理设置与观察范围", "Manage settings & scope"))
                        .font(.caption)
                        .foregroundStyle(NanoTheme.muted)
                        .lineLimit(1)
                }
                Spacer(minLength: 4)
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(NanoTheme.muted.opacity(0.65))
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .background(NanoTheme.softAccent.opacity(0.75), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .strokeBorder(NanoTheme.accent.opacity(0.18), lineWidth: 1)
            }
            .contentShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("personal-agent-settings")
        .accessibilityHint(L("打开个人助手配置", "Open personal assistant settings"))
        .accessibilityAction(named: L("发消息", "Message")) {
            if let chat = assistant.conversation_id { onOpenChat(chat) }
        }
    }

    private func crewCardRow(_ contact: Contact) -> some View {
        let id = contact.agent_id ?? contact.user_id
        let owned = contact.owner_id != nil && (contact.owner_id == user.id || contact.owner_id == user.owner_id)
        let isOpening = openingChatAgentID == id
        let subtitleParts: [String] = {
            var parts: [String] = []
            if !owned, let owner = contact.owner_display_name, !owner.isEmpty {
                parts.append(owner)
            }
            if let node = contact.node_name, !node.isEmpty {
                parts.append(node)
            }
            return parts
        }()

        return NavigationLink {
            AgentProfileView(client: client, user: user, contact: contact, onOpenChat: onOpenChat)
        } label: {
            HStack(alignment: .center, spacing: 12) {
                ZStack {
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(assistantPaper(id, contact.avatar_variant))
                        .frame(width: 44, height: 44)
                    AvatarView(id: .contact(contact), size: 36)
                }
                .overlay(alignment: .bottomTrailing) {
                    if let status = contact.status {
                        Circle()
                            .fill(status == "online" ? Color.green : Color.secondary)
                            .frame(width: 9, height: 9)
                            .overlay(Circle().stroke(NanoTheme.surface, lineWidth: 1.5))
                            .offset(x: 2, y: 2)
                            .accessibilityLabel(settingsStatus(status))
                    }
                }

                VStack(alignment: .leading, spacing: 3) {
                    if typeSize.isAccessibilitySize {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(contact.display_name)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(NanoTheme.ink)
                                .fixedSize(horizontal: false, vertical: true)
                            if let scope = scopeTag(contact.collaboration_scope) {
                                CrewdenStatusPill(text: scope.title, tone: scope.tone)
                            }
                        }
                    } else {
                        HStack(spacing: 6) {
                            Text(contact.display_name)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(NanoTheme.ink)
                                .lineLimit(1)
                            if let scope = scopeTag(contact.collaboration_scope) {
                                CrewdenStatusPill(text: scope.title, tone: scope.tone)
                            }
                        }
                    }
                    if !subtitleParts.isEmpty {
                        Text(subtitleParts.joined(separator: " · "))
                            .font(.caption)
                            .foregroundStyle(NanoTheme.muted)
                            .lineLimit(1)
                    }
                    if contact.lifecycle_disabled == true { CrewdenStatusPill(text: L("已停用", "Disabled"), tone: .neutral) }
                }
                Spacer(minLength: 4)
                if isOpening {
                    ProgressView().controlSize(.mini).tint(NanoTheme.muted)
                } else {
                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(NanoTheme.muted.opacity(0.5))
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, minHeight: 58, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .modifier(ColleaguePresence(contactID: contact.id, enabled: !owned, client: client, directory: directory))
        .accessibilityAction(named: L("发消息", "Message")) {
            Task { await openDirectChat(contact) }
        }
    }

    private func scopeTag(_ scope: String?) -> (title: String, tone: CrewdenIconTone)? {
        switch scope {
        case "owner_only": return (L("私有", "Private"), .neutral)
        case "project": return (L("项目级", "Project"), .warm)
        case "team": return (L("团队", "Team"), .brand)
        default: return nil
        }
    }

    private func openDirectChat(_ contact: Contact) async {
        let agentID = contact.agent_id ?? contact.user_id
        guard openingChatAgentID == nil else { return }
        openingChatAgentID = agentID
        quickChatError = nil
        defer { openingChatAgentID = nil }
        do {
            let body: [String: JSONValue] = [
                "title": .string(contact.display_name),
                "type": .string("direct"),
                "participants": .array([
                    .object(["type": .string("user"), "id": .string(user.id)]),
                    .object(["type": .string("agent"), "id": .string(agentID)]),
                ]),
            ]
            let chat: AgentChatCreated = try await client.send("/im/v1/conversations", body: body)
            onOpenChat(chat.id)
        } catch {
            quickChatError = agentError(error)
        }
    }

    private func load() async {
        await directory.reload(client, kind: "agent", search: search)
        if !Task.isCancelled { await loadPersonal() }
    }
    private func loadPersonal() async {
        let read = UUID()
        personalRead = read
        do {
            let value: NativePersonalAgentState = try await client.get("/im/v1/personal-agent")
            guard !Task.isCancelled, read == personalRead else { return }
            personal = value; personalError = nil
        } catch {
            guard !Task.isCancelled, read == personalRead else { return }
            if assistantAccessLost(error) { personal = nil }
            personalError = L("个人助手暂时无法读取，其他助手仍可使用。", "Personal assistant unavailable. Other assistants are still available.")
        }
    }
}

/// Presence events are private to the computer owner. Refresh colleagues only while their rows are on screen.
private struct ColleaguePresence: ViewModifier {
    let contactID: String
    let enabled: Bool
    let client: IMClient
    let directory: ContactDirectoryPages
    @Environment(\.scenePhase) private var phase
    @State private var visible = false

    func body(content: Content) -> some View {
        content.onScrollVisibilityChange { visible = $0 }
            .task(id: enabled && visible && phase == .active) {
                guard enabled && visible && phase == .active else { return }
                while !Task.isCancelled {
                    do { try await Task.sleep(for: .seconds(3)) } catch { return }
                    await directory.refreshContact(contactID, client: client)
                }
            }
    }
}

struct NativePersonalAgentState: Decodable, Sendable {
    var binding: Binding?
    var creation: JSONValue?
    struct Binding: Decodable, Sendable, PersonalAvatarBinding {
        var agent_id: String; var display_name: String; var status: String
        var node_id: String?; var conversation_id: String?; var avatar_variant: Int?; var collaboration_scope: String?
    }
}

struct AgentProfileView: View {
    let client: IMClient; let user: AuthUser; let contact: Contact; let onOpenChat: @MainActor (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var error: String?
    @State private var openingChat = false
    @State private var refreshedContact: Contact?
    @State private var awaitingVisibility = false
    @State private var contactRevision = 0
    @State private var statusError: String?
    @State private var deleted = false
    @Environment(\.scenePhase) private var scenePhase
    private var shownContact: Contact { refreshedContact ?? contact }
    private var agentID: String { shownContact.agent_id ?? shownContact.user_id }
    private var owned: Bool { shownContact.owner_id == user.id || shownContact.owner_id == user.owner_id }
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                VStack(alignment: .leading, spacing: 22) {
                    HStack(alignment: .center, spacing: 14) {
                        VStack(alignment: .leading, spacing: 7) {
                            if let owner = shownContact.owner_display_name {
                                Text(owned ? L("我的助手", "My assistant") : L("\(owner) 的助手", "Assistant for \(owner)"))
                                    .font(.subheadline.weight(.medium)).foregroundStyle(.secondary)
                            }
                            Text(shownContact.display_name).font(.largeTitle.bold()).foregroundStyle(NanoTheme.ink)
                            if let status = shownContact.status {
                                HStack(spacing: 6) {
                                    Circle().fill(status == "online" ? Color.green : Color.secondary).frame(width: 8, height: 8)
                                    Text(settingsStatus(status))
                                }.font(.subheadline).foregroundStyle(.secondary)
                            }
                        }
                        Spacer(minLength: 0)
                        AvatarView(id: .contact(shownContact), size: 86)
                    }
                    Button { Task { await openChat() } } label: {
                        Label(L("发消息", "Message"), systemImage: "bubble.left.fill")
                            .font(.headline).padding(.horizontal, 14).frame(minHeight: 42)
                            .background(NanoTheme.ink, in: Capsule()).foregroundStyle(NanoTheme.surface)
                    }.buttonStyle(.plain).disabled(openingChat)
                }.padding(20).frame(maxWidth: .infinity, alignment: .leading)
                    .background(assistantPaper(agentID, shownContact.avatar_variant), in: RoundedRectangle(cornerRadius: 22))
                if let error { ErrorNotice(message: error) }
                if let statusError { Text(statusError).font(.footnote).foregroundStyle(.secondary) }
                else if shownContact.status == "offline" { Text(L("节点重新上线后，助手就能回复。", "The assistant can reply once its node reconnects.")).font(.footnote).foregroundStyle(.secondary) }
                if shownContact.work_mode == "global" {
                    NavigationLink {
                        AgentWorkView(client: client, agentID: agentID, canManage: owned, onOpenChat: onOpenChat, displayName: shownContact.display_name)
                    } label: {
                        CrewdenDestination(title: L("工作记录", "Work records"), symbol: "clock.arrow.circlepath")
                    }.accessibilityLabel(L("工作记录", "Work records"))
                }
                if owned {
                    VStack(alignment: .leading, spacing: 0) {
                        Text(L("管理", "Manage")).font(.headline).padding(.bottom, 3)
                        NavigationLink {
                            AgentConfigView(client: client, agentID: agentID, personal: shownContact.role == "personal", onDeleted: shownContact.role == "personal" ? nil : { deleted = true })
                        } label: { CrewdenDestination(title: L("助手设置", "Assistant settings"), symbol: "slider.horizontal.3") }
                        Divider()
                        NavigationLink { AgentChannelsView(client: client, agentID: agentID) } label: {
                            CrewdenDestination(title: L("外部通道", "Channels"), symbol: "antenna.radiowaves.left.and.right")
                        }
                        if shownContact.work_mode == "global" {
                            Divider()
                            NavigationLink { AgentEventSourcesView(client: client, agentID: agentID) } label: {
                                CrewdenDestination(title: L("外部事件源", "Event sources"), symbol: "bolt.horizontal.circle")
                            }
                        }
                        Divider()
                        NavigationLink { AgentSkillsView(client: client, agentID: agentID, canManage: owned, global: shownContact.work_mode == "global", onOpenChat: onOpenChat) } label: {
                            CrewdenDestination(title: L("技能使用情况", "Skill usage"), symbol: "sparkles")
                        }
                    }
                }
                DisclosureGroup(L("助手资料", "Assistant details")) {
                    VStack(alignment: .leading, spacing: 12) {
                        if let computer = shownContact.node_name { LabeledContent(L("运行节点", "Node"), value: computer) }
                        LabeledContent(L("助手 ID", "Assistant ID"), value: agentID).textSelection(.enabled)
                        LabeledContent(L("管理者", "Owner"), value: shownContact.owner_display_name ?? shownContact.owner_id ?? "—")
                        LabeledContent(L("工作模式", "Work mode"), value: shownContact.work_mode == "global" ? L("全局模式", "Global") : L("单会话", "Single conversation"))
                    }.font(.subheadline).padding(.top, 8)
                }
                AgentLifecycleControls(client: client, agentID: agentID, canManage: owned, online: shownContact.status == "online", groupDisableAction: true)
            }.padding(.horizontal, 20).padding(.top, 8).padding(.bottom, 24)
        }.buttonStyle(.plain).background(NanoTheme.surface)
            .navigationTitle(L("助手详情", "Assistant profile")).navigationBarTitleDisplayMode(.inline).toolbar(.hidden, for: .tabBar)
            .onAppear { if deleted { dismiss() } }
            .opacity(awaitingVisibility ? 0 : 1)
            .disabled(awaitingVisibility)
            .accessibilityHidden(awaitingVisibility)
            .overlay { if awaitingVisibility { ProgressView() } }
            .onReceive(NotificationCenter.default.publisher(for: .crewdenContactsInvalidated)) { note in
                guard note.object as? IMClient === client else { return }
                if let delta = note.contactDelta {
                    if delta.removed_user_ids.contains(contact.id) {
                        awaitingVisibility = true
                        dismiss()
                    } else if let replacement = delta.upserts.first(where: { $0.id == contact.id }) {
                        refreshedContact = replacement
                        awaitingVisibility = false
                    } else { return }
                } else {
                    awaitingVisibility = true
                }
                contactRevision += 1
            }
            .task(id: [String(scenePhase == .active), String(contactRevision)]) {
                guard scenePhase == .active else { return }
                if contactRevision != 0 {
                    do { try await Task.sleep(for: awaitingVisibility ? .milliseconds(250) : .seconds(3)) } catch { return }
                }
                repeat {
                    let owner = contactRevision
                    do {
                        let current = try await client.contact(userID: contact.user_id)
                        try Task.checkCancellation()
                        guard owner == contactRevision else { return }
                        refreshedContact = current; statusError = nil
                        awaitingVisibility = false
                    } catch let failure as APIError where [403, 404].contains(failure.status) {
                        guard !Task.isCancelled, owner == contactRevision else { return }
                        dismiss()
                        return
                    } catch is CancellationError { return } catch { statusError = L("状态更新失败，显示最后已知信息。", "Status update failed. Showing last known information.") }
                    try? await Task.sleep(for: .seconds(3))
                } while !Task.isCancelled
            }
    }
    private func openChat() async {
        openingChat = true; defer { openingChat = false }
        do {
            let body: [String: JSONValue] = ["title": .string(shownContact.display_name), "type": .string("direct"), "participants": .array([.object(["type": .string("user"), "id": .string(user.id)]), .object(["type": .string("agent"), "id": .string(agentID)])])]
            let chat: AgentChatCreated = try await client.send("/im/v1/conversations", body: body)
            onOpenChat(chat.id)
        } catch { self.error = agentError(error) }
    }
}

extension Notification.Name {
    static let crewdenNodeStatusChanged = Notification.Name("Crewden.Node.StatusChanged")
}
