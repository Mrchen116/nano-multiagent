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

struct CreationNodeDirectory {
    private(set) var nodes: [AgentNode] = []
    private var changesDuringRead: [String: String]?
    var isLoading: Bool { changesDuringRead != nil }

    mutating func beginRead() { changesDuringRead = [:] }
    mutating func finishRead(_ snapshot: [AgentNode]) {
        nodes = snapshot.map { node in
            var node = node
            if let latest = changesDuringRead?[node.id] { node.status = latest }
            return node
        }
        changesDuringRead = nil
    }

    mutating func failedRead(_ error: Error) {
        changesDuringRead = nil
        if let api = error as? APIError, [401, 403, 404].contains(api.status) { nodes = [] }
    }

    mutating func updateStatus(id: String, status: String) {
        changesDuringRead?[id] = status
        if let index = nodes.firstIndex(where: { $0.id == id }) { nodes[index].status = status }
    }
}

struct AgentCreateView: View {
    let client: IMClient
    var nodeID: String? = nil
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var capabilityToast: CapabilityToastMessage?
    @Environment(\.scenePhase) private var scenePhase
    @State private var directory = CreationNodeDirectory()
    @State private var optionsRetry = 0
    @State private var nodesError: String?
    @State private var catalogError: String?
    @State private var draftCatalogNode: String?
    @State private var selectionEdited = false
    private var nodes: [AgentNode] { directory.nodes }
    private var nodeOnline: Bool { nodes.first { $0.id == selectedNode }?.status == "online" }
    @State private var selectedNode = ""
    @State private var capabilities: AgentCapabilities?
    @State private var draft: AgentDraft
    @State private var initialDraft: AgentDraft
    @State private var resolvedApproval: String?
    private var approvalWorkspace: String {
        if customWorkspace { return draft.workspace_root.trimmingCharacters(in: .whitespacesAndNewlines) }
        guard !draft.agent_id.isEmpty else { return "" }
        return capabilities?.default_workspace_template?.replacingOccurrences(of: "{agent_id}", with: draft.agent_id) ?? ""
    }
    @State private var purpose = "general"
    @State private var selectedVariant = 0
    @State private var choosingAppearance = false
    @State private var advanced = false
    @State private var openingChat = false
    init(client: IMClient, nodeID: String? = nil) {
        self.client = client; self.nodeID = nodeID
        var initial = AgentDraft()
        initial.agent_id = "agent-" + String(UUID().uuidString.prefix(8)).lowercased()
        _draft = State(initialValue: initial); _initialDraft = State(initialValue: initial)
    }
    private var hasEdits: Bool { draft != initialDraft || customWorkspace || selectedVariant != 0 }

    @State private var customWorkspace = false
    @State private var proactiveDisabledInGlobal = false
    @State private var error: String?
    @State private var busy = false
    @State private var pending = false
    @State private var created: AgentConfig?
    @State private var confirmWorkspace = false
    @State private var confirmLeave = false
    @State private var preview: AgentPrompt?
    private var isExternalCli: Bool { draft.main_runtime != "dsh" }
    private var mainRuntimes: [WorkerRuntimeCatalogItem] {
        (capabilities?.main_runtimes ?? capabilities?.worker_runtimes ?? []).filter { $0.runtime != "dsh" }
    }
    private var readyCliRuntimes: [WorkerRuntimeCatalogItem] { mainRuntimes.filter { $0.ready_for_main == true } }
    private var activeCliEntry: WorkerRuntimeCatalogItem? {
        isExternalCli ? mainRuntimes.first(where: { $0.runtime == draft.main_runtime }) : nil
    }
    private var hasReadyMainRuntime: Bool {
        if isExternalCli { return activeCliEntry?.ready_for_main == true }
        return capabilities?.models.isEmpty == false || !readyCliRuntimes.isEmpty
    }
    private var canCreate: Bool { !busy && !pending && nodesError == nil && capabilities?.node_id == selectedNode && draft.initialRoleIsValid && draft.workerPolicyValidationError(capabilities: capabilities) == nil && !selectedNode.isEmpty && hasReadyMainRuntime && !draft.agent_id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !draft.display_name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && (!customWorkspace || !draft.workspace_root.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty) && nodes.first(where: { $0.id == selectedNode })?.status == "online" }

    @State private var addingFallback = ""
    @State private var showFallbacks = false
    private var models: [AgentModelOption] {
        if isExternalCli {
            return (activeCliEntry?.models ?? []).map { opt in
                let reasoning: AgentModelOption.Reasoning? = (opt.reasoning_efforts?.isEmpty == false)
                    ? AgentModelOption.Reasoning(kind: "selectable", default: opt.default_reasoning_effort ?? opt.reasoning_efforts?.first, levels: opt.reasoning_efforts)
                    : nil
                return AgentModelOption(name: opt.id, provider: nil, reasoning: reasoning, display_name: opt.display_name, provider_display_name: nil)
            }
        }
        return capabilities?.models ?? []
    }
    private var activeDefaultModel: String? {
        isExternalCli ? activeCliEntry?.default_model : capabilities?.platform_default_model
    }
    private var reasoning: AgentModelOption.Reasoning? {
        models.first { $0.name == (draft.default_model.isEmpty ? activeDefaultModel : draft.default_model) }?.reasoning
    }
    private var defaultModelLabel: String {
        if isExternalCli {
            return L("跟随引擎默认", "Engine default") + (activeDefaultModel.map { " · " + modelLabel($0) } ?? "")
        }
        return L("平台默认", "Platform default") + (capabilities?.platform_default_model.map { " · " + modelLabel($0) } ?? "")
    }
    private func modelLabel(_ name: String) -> String { models.first { $0.name == name }?.displayLabel ?? name }

    var body: some View {
        CrewdenFormPage {
            if let created {
                CrewdenHeroCard(tint: NanoTheme.softAccent.opacity(0.75)) {
                    VStack(spacing: 12) {
                        AvatarView(id: .created(created), size: 84)
                        Text(created.display_name).font(.title2.bold()).foregroundStyle(NanoTheme.ink)
                        CrewdenStatusPill(text: L("助手已创建", "Assistant created"), tone: .success, dot: .green)
                        Button(openingChat ? L("正在打开…", "Opening…") : L("开始聊天", "Start chatting")) {
                            Task { await openCreatedChat(created) }
                        }
                        .buttonStyle(.crewdenPrimaryFull)
                        .disabled(openingChat)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
                }
                CrewdenFeedbackBanner(error: error)
            } else {
                Group {
                    // Identity & purpose hero
                    CrewdenHeroCard(tint: assistantPaper(draft.agent_id, selectedVariant)) {
                        HStack(spacing: 14) {
                            Button { choosingAppearance.toggle() } label: {
                                ZStack(alignment: .bottomTrailing) {
                                    PortraitPreview(personal: false, variant: selectedVariant, size: 58)
                                    Image(systemName: "paintpalette.fill").font(.caption2).frame(width: 22, height: 22)
                                        .foregroundStyle(NanoTheme.accent).background(NanoTheme.surface, in: Circle())
                                }
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(L("助手形象", "Appearance"))

                            VStack(alignment: .leading, spacing: 5) {
                                Text(L("名称", "Name")).font(.caption.weight(.medium)).foregroundStyle(NanoTheme.muted)
                                TextField(L("例如：研究助手", "For example: Research assistant"), text: $draft.display_name)
                                    .font(.headline)
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 7)
                                    .background(NanoTheme.surface.opacity(0.88), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                                    .overlay {
                                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                                            .strokeBorder(NanoTheme.border, lineWidth: 1)
                                    }
                            }
                        }
                        if choosingAppearance {
                            PortraitPicker(personal: false, variant: $selectedVariant)
                                .padding(.top, 4)
                        }
                    }

                    // Purpose, Role, Scope
                    CrewdenSection(L("让它帮你做什么？", "What should it help with?")) {
                        VStack(alignment: .leading, spacing: 8) {
                            Text(L("用途模板", "Purpose preset"))
                                .font(.caption.weight(.medium))
                                .foregroundStyle(NanoTheme.muted)
                            CrewdenSegmentControl(
                                options: [
                                    CrewdenSegmentOption(value: "general", title: L("日常协助", "General")),
                                    CrewdenSegmentOption(value: "research", title: L("研究对比", "Research")),
                                    CrewdenSegmentOption(value: "writing", title: L("写作策划", "Writing")),
                                ],
                                selection: $purpose
                            )
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)

                        CrewdenDivider()

                        CrewdenFieldRow(
                            label: L("初始角色约定", "Initial role agreement"),
                            prompt: L("说明目标或偏好，可稍后调整", "Describe goals or preferences; edit later"),
                            text: $draft.initial_role,
                            axis: .vertical,
                            lineLimit: 2...5,
                            accessibilityLabel: L("初始角色约定", "Initial role agreement")
                        )
                        if !draft.initialRoleIsValid {
                            Text(L("初始角色约定超过 2,000 个 UTF-16 码元上限。", "The initial role exceeds the 2,000 UTF-16 unit limit."))
                                .font(.caption)
                                .foregroundStyle(.red)
                                .padding(.horizontal, 14)
                                .padding(.bottom, 8)
                        }

                        CrewdenDivider()

                        VStack(alignment: .leading, spacing: 8) {
                            Text(L("协作范围", "Collaboration scope"))
                                .font(.caption.weight(.medium))
                                .foregroundStyle(NanoTheme.muted)
                            CrewdenSegmentControl(
                                options: [
                                    CrewdenSegmentOption(value: "team", title: L("团队公开", "Team public")),
                                    CrewdenSegmentOption(value: "project", title: L("项目级", "Project")),
                                    CrewdenSegmentOption(value: "owner_only", title: L("私有", "Private")),
                                ],
                                selection: $draft.collaboration_scope
                            )
                            Text(draft.collaboration_scope == "owner_only"
                                 ? L("对团队同事隐藏，仅可与你及你名下的其他助手通信或组建内部私密群。", "Hidden from teammates; collaborates only with you and your own assistants.")
                                 : draft.collaboration_scope == "project"
                                   ? L("仅面向与该助手共处同一私密群的项目同事开放发现与私聊（全局模式下含工作记录）。", "Visible and open for direct chat (and Global Work in global mode) only to teammates sharing an active private group with this assistant.")
                                   : L("团队同事可发现并私聊该助手，也可拉入协作群。", "Teammates can find and message this assistant or add it to groups."))
                                .font(.caption)
                                .foregroundStyle(NanoTheme.muted)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                    }

                    // Run location
                    CrewdenSection(L("运行位置", "Run on")) {
                        let selectedNodeObj = nodes.first(where: { $0.id == selectedNode })
                        let nodeTitle = selectedNodeObj.map { $0.name + " · " + settingsStatus($0.status) } ?? L("选择节点", "Select node")
                        Menu {
                            Picker(L("节点", "Node"), selection: $selectedNode) {
                                Text(L("选择节点", "Select node")).tag("")
                                ForEach(nodes) { Text($0.name + " · " + settingsStatus($0.status)).tag($0.node_id) }
                            }
                        } label: {
                            CrewdenRow(L("运行节点", "Node"), subtitle: nodeTitle, symbol: "desktopcomputer", tone: .brand) {
                                Image(systemName: "chevron.up.chevron.down").font(.caption).foregroundStyle(NanoTheme.accent)
                            }
                        }
                        .buttonStyle(.plain)

                        if nodes.isEmpty && !directory.isLoading && nodesError == nil {
                            CrewdenDivider()
                            Text(L("还没有已连接的节点。请先在“我的”绑定节点。", "No connected nodes. Bind one in Me first."))
                                .font(.caption)
                                .foregroundStyle(NanoTheme.muted)
                                .padding(14)
                        }
                        if !selectedNode.isEmpty {
                            CrewdenDivider()
                            NavigationLink {
                                ModelServicesView(client: client, nodeID: selectedNode)
                            } label: {
                                CrewdenNavRow(
                                    title: L("管理此节点的模型服务", "Manage this node's models"),
                                    symbol: "square.stack.3d.up",
                                    tone: .neutral
                                )
                            }
                            .buttonStyle(.plain)
                            if capabilities?.models.isEmpty == true && readyCliRuntimes.isEmpty {
                                Text(L("还没有可用模型，请先添加模型服务或使用电脑端登录外部 CLI。", "No models are available. Add a model service or sign in to a local CLI on your computer."))
                                    .font(.caption)
                                    .foregroundStyle(.orange)
                                    .padding(.horizontal, 14)
                                    .padding(.bottom, 10)
                            }
                        }
                        if selectedNodeObj?.status == "offline" {
                            CrewdenDivider()
                            Text(L("节点离线，恢复连接后可创建助手。", "This node is offline. Reconnect it to create an assistant."))
                                .font(.caption)
                                .foregroundStyle(.orange)
                                .padding(14)
                        }
                    }

                    // Models, Approval & Background Engine
                    createModelAndApprovalSection

                    // Advanced settings
                    CrewdenSection {
                        Button {
                            withAnimation(.easeInOut(duration: 0.16)) { advanced.toggle() }
                        } label: {
                            CrewdenRow(
                                L("高级设置", "Advanced settings"),
                                subtitle: L("标识、工作模式、目录与能力定制", "ID, work mode, directory & capabilities"),
                                symbol: "slider.horizontal.3",
                                tone: .neutral
                            ) {
                                Image(systemName: advanced ? "chevron.up" : "chevron.down")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(NanoTheme.muted)
                            }
                        }
                        .buttonStyle(.plain)

                        if advanced {
                            CrewdenDivider()
                            CrewdenFieldRow(
                                label: L("助手标识", "Assistant ID"),
                                prompt: "Agent ID",
                                text: $draft.agent_id,
                                monospaced: true,
                                autocapitalization: .never,
                                autocorrectionDisabled: true
                            )
                            CrewdenDivider()
                            VStack(alignment: .leading, spacing: 8) {
                                Text(L("工作模式", "Work mode"))
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(NanoTheme.muted)
                                CrewdenSegmentControl(
                                    options: [
                                        CrewdenSegmentOption(value: "global", title: L("全局模式", "Global")),
                                        CrewdenSegmentOption(value: "single_thread", title: L("单会话", "Single chat")),
                                    ],
                                    selection: $draft.work_mode
                                )
                                Text(L("工作模式和目录在创建后固定。", "Work mode and directory are fixed after creation."))
                                    .font(.caption)
                                    .foregroundStyle(NanoTheme.muted)
                            }
                            .padding(.horizontal, 14)
                            .padding(.vertical, 10)

                            CrewdenDivider()
                            CrewdenToggleRow(
                                title: L("自定义工作目录", "Custom working directory"),
                                subtitle: customWorkspace ? nil : L("使用节点默认目录", "Use the node's default directory"),
                                isOn: $customWorkspace
                            )
                            if customWorkspace {
                                CrewdenFieldRow(
                                    label: L("工作目录路径", "Directory path"),
                                    prompt: L("节点上的绝对路径", "Absolute path on node"),
                                    text: $draft.workspace_root,
                                    monospaced: true,
                                    autocapitalization: .never,
                                    autocorrectionDisabled: true
                                )
                            }

                            CrewdenDivider()
                            NavigationLink {
                                AgentToolsAndFeaturesView(
                                    draft: $draft,
                                    capabilities: capabilities,
                                    personal: false,
                                    disabled: pending,
                                    onCapabilityChange: changeCapabilities,
                                    capabilityToast: $capabilityToast
                                )
                            } label: {
                                CrewdenNavRow(
                                    title: L("工具与特性", "Tools & features"),
                                    symbol: "wrench.and.screwdriver.fill",
                                    tone: .brand
                                )
                            }
                            .buttonStyle(.plain)

                            CrewdenDivider()
                            NavigationLink {
                                AgentSkillsPickerView(
                                    draft: $draft,
                                    capabilities: capabilities,
                                    personal: false,
                                    disabled: pending,
                                    onCapabilityChange: changeCapabilities,
                                    capabilityToast: $capabilityToast
                                )
                            } label: {
                                CrewdenNavRow(
                                    title: L("技能选择", "Skills"),
                                    symbol: "sparkles",
                                    tone: .warm
                                )
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                .disabled(pending)

                CrewdenFeedbackBanner(error: nodesError ?? catalogError, retryTitle: L("重新读取节点与能力", "Retry node and capabilities")) {
                    optionsRetry += 1
                }
                CrewdenFeedbackBanner(error: error)

                if pending {
                    CrewdenSection(contentPadding: EdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14)) {
                        VStack(alignment: .leading, spacing: 10) {
                            Text(L("创建已提交，等待节点确认。", "Creation submitted; waiting for the node."))
                                .font(.subheadline)
                            Button(L("重读创建结果", "Check creation result")) { Task { await reconcile() } }
                                .buttonStyle(.crewdenSecondaryFull)
                        }
                    }
                } else {
                    VStack(spacing: 10) {
                        Button {
                            Task { await create(confirmed: false) }
                        } label: {
                            HStack(spacing: 6) {
                                if busy { ProgressView().controlSize(.mini).tint(NanoTheme.surface) }
                                Text(busy ? L("创建中…", "Creating…") : L("创建助手", "Create assistant"))
                            }
                        }
                        .buttonStyle(.crewdenPrimaryFull)
                        .disabled(!canCreate)

                        Button(L("预览指令", "Preview instructions")) { Task { await loadPreview() } }
                            .buttonStyle(.crewdenOutlineFull)
                            .disabled(capabilities == nil || busy)
                    }
                }
            }
        }
        .capabilityToast($capabilityToast)
        .disabled(busy)
        .navigationTitle(L("新建助手", "New assistant")).navigationBarTitleDisplayMode(.inline).toolbar(.hidden, for: .tabBar)
        .navigationBarBackButtonHidden(created == nil)
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button(created == nil ? L("取消", "Cancel") : L("关闭", "Close")) { if created == nil && hasEdits { confirmLeave = true } else { dismiss() } } } }
        .toolbar { if created == nil && !pending { ToolbarItem(placement: .confirmationAction) { Button(busy ? L("创建中…", "Creating…") : L("创建", "Create")) { Task { await create(confirmed: false) } }.disabled(!canCreate) } } }
        .interactiveDismissDisabled(created == nil && hasEdits)
        .confirmationDialog(L("放弃未保存的草稿？", "Discard unsaved draft?"), isPresented: $confirmLeave, titleVisibility: .visible) { Button(L("放弃", "Discard"), role: .destructive) { dismiss() } }
        .confirmationDialog(L("该目录已存在。确认使用并初始化工作文件？", "This directory exists. Use it and initialize workspace files?"), isPresented: $confirmWorkspace, titleVisibility: .visible) { Button(L("确认使用此目录", "Use this directory")) { Task { await create(confirmed: true) } } }
        .sheet(item: $preview) { value in AgentTextSheet(title: L("指令预览", "Instruction preview"), text: value.prompt, preview: true) }
        .task(id: [String(scenePhase == .active), String(optionsRetry)]) {
            if scenePhase == .active && created == nil { await loadNodes() }
        }
        .onReceive(NotificationCenter.default.publisher(for: .crewdenNodeStatusChanged)) { event in
            guard let sender = event.object as? IMClient, sender === client, scenePhase == .active, created == nil,
                  let id = event.userInfo?["node_id"] as? String, let status = event.userInfo?["status"] as? String else { return }
            let unknownNode = !nodes.contains { $0.id == id }
            directory.updateStatus(id: id, status: status)
            if unknownNode && !directory.isLoading { optionsRetry += 1 }
        }
        .task(id: [selectedNode, String(nodeOnline), String(optionsRetry), String(scenePhase == .active)]) {
            if scenePhase == .active && created == nil { await loadCapabilities() }
        }
        .task(id: [selectedNode, approvalWorkspace]) {
            resolvedApproval = nil
            guard !selectedNode.isEmpty, !approvalWorkspace.isEmpty else { return }
            do {
                try await Task.sleep(for: .milliseconds(300))
                let result: JSONValue = try await client.get("/im/v1/nodes/" + agentSegment(selectedNode) + "/approval", query: IMQuery.controlNodeApproval(workspace_root: approvalWorkspace))
                try Task.checkCancellation()
                resolvedApproval = result["inherited_approval_rules"].stringValue
            } catch { }
        }
        .onChange(of: purpose) { _, value in
            let instruction = value == "research" ? L("整理资料并比较方案，说明依据和待确认事项。", "Research and compare options, explaining evidence and open questions.") : value == "writing" ? L("协助构思、写作和修改，保留事实与原意。", "Help plan, write and revise while preserving facts and intent.") : ""
            draft.description = value == "research" ? L("研究与资料比较", "Research and comparison") : value == "writing" ? L("写作与内容策划", "Writing and planning") : ""
            draft.initial_role = instruction
        }
        .onChange(of: draft.work_mode) { _, mode in
            guard let capabilities else { return }
            if mode == "single_thread" {
                draft.features.removeValue(forKey: "proactive_planning")
                draft.worker_policy = nil
            } else if mode == "global", proactiveDisabledInGlobal {
                draft.features["proactive_planning"] = false
            }
            let modeFeatures = capabilities.featuresForMode(mode: mode, personal: false)
            let active = draft.effectiveFeatures(capabilities: capabilities, personal: false)
            for feature in modeFeatures where active[feature.key] == true {
                _ = draft.changeCapability(.init(kind: "feature", name: feature.key, enabled: true), capabilities: capabilities)
            }
            if mode == "global", !proactiveDisabledInGlobal,
               modeFeatures.contains(where: { $0.key == "proactive_planning" }),
               draft.effectiveFeatures(capabilities: capabilities, personal: false)["task_graph"] != false {
                _ = draft.changeCapability(.init(kind: "feature", name: "proactive_planning", enabled: true), capabilities: capabilities)
            }
            draft.tool_allowlist = draft.sanitizeStaticTools(personal: false, capabilities: capabilities)
        }
    }

    private var createModelAndApprovalSection: some View {
        let rules = (customWorkspace || !approvalWorkspace.isEmpty) ? resolvedApproval : capabilities?.inherited_approval_rules
        let inherited = ["cc": "CC", "codex": "Codex", "dsh": "DSH"][rules ?? ""] ?? L("待节点确认", "Awaiting node")
        let selectedModelDisplay = draft.default_model.isEmpty ? defaultModelLabel : modelLabel(draft.default_model)
        let reasoningDisplay: String = {
            if reasoning?.kind == "selectable" {
                return draft.reasoning_effort.isEmpty
                    ? (L("模型默认", "Model default") + (reasoning?.default.map { " · \(reasoningLevelLabel($0))" } ?? ""))
                    : reasoningLevelLabel(draft.reasoning_effort)
            }
            return draft.reasoning_effort.isEmpty ? L("模型固定或未报告", "Fixed or unreported") : reasoningLevelLabel(draft.reasoning_effort)
        }()

        return CrewdenSection(L("模型与执行", "Model & execution")) {
            if !readyCliRuntimes.isEmpty || isExternalCli {
                let dshAvailable = !(capabilities?.models.isEmpty ?? true)
                Menu {
                    Picker(L("主运行引擎", "Main runtime"), selection: Binding(
                        get: { draft.main_runtime },
                        set: { next in draft.switchMainRuntime(to: next) }
                    )) {
                        if dshAvailable || draft.main_runtime == "dsh" {
                            Text(L("内置引擎 (LLM API)", "Built-in engine (LLM API)")).tag("dsh")
                        }
                        ForEach(readyCliRuntimes) { item in
                            Text(WorkerRuntimeOrder.displayName(item.runtime, catalog: mainRuntimes)).tag(item.runtime)
                        }
                    }
                } label: {
                    CrewdenRow(
                        L("主运行引擎", "Main runtime"),
                        subtitle: draft.main_runtime == "dsh" ? L("内置引擎 (LLM API)", "Built-in engine (LLM API)") : WorkerRuntimeOrder.displayName(draft.main_runtime, catalog: mainRuntimes),
                        symbol: "terminal",
                        tone: .brand
                    ) {
                        Image(systemName: "chevron.up.chevron.down").font(.caption).foregroundStyle(NanoTheme.accent)
                    }
                }
                .buttonStyle(.plain)
                .disabled(capabilities == nil)

                if isExternalCli {
                    Text(L("该助手由电脑端外部 CLI / 自定义 ACP 引擎驱动：原生轨迹、工作区插件与备用模型链不适用，长任务通过后台执行引擎派工。", "Powered by your computer’s external CLI / custom ACP engine: native trajectories, workspace plugins, and fallback chains do not apply; background delegation uses worker engines."))
                        .font(.caption)
                        .foregroundStyle(NanoTheme.muted)
                        .padding(.horizontal, 14)
                        .padding(.bottom, 8)
                }

                CrewdenDivider()
            }

            Menu {
                Picker(L("主模型", "Primary model"), selection: Binding(
                    get: { draft.default_model },
                    set: { next in
                        guard next != draft.default_model else { return }
                        draft.default_model = next
                        draft.reasoning_effort = ""
                        let effective = next.isEmpty ? capabilities?.platform_default_model : next
                        draft.model_fallbacks.removeAll { $0 == effective }
                    }
                )) {
                    Text(defaultModelLabel).tag("")
                    if !draft.default_model.isEmpty && !models.contains(where: { $0.name == draft.default_model }) {
                        Text(draft.default_model + L("（当前不可用）", " (unavailable)")).tag(draft.default_model)
                    }
                    ForEach(models) { model in Text(model.displayLabel).tag(model.name) }
                }
            } label: {
                CrewdenRow(L("主模型", "Primary model"), subtitle: selectedModelDisplay, symbol: "sparkles", tone: .brand) {
                    Image(systemName: "chevron.up.chevron.down").font(.caption).foregroundStyle(NanoTheme.accent)
                }
            }
            .buttonStyle(.plain)
            .disabled(capabilities == nil)

            CrewdenDivider()

            if reasoning?.kind == "selectable" {
                Menu {
                    Picker(L("推理强度", "Reasoning effort"), selection: $draft.reasoning_effort) {
                        Text(L("模型默认", "Model default") + (reasoning?.default.map { " · \(reasoningLevelLabel($0))" } ?? "")).tag("")
                        if !draft.reasoning_effort.isEmpty && !(reasoning?.levels ?? []).contains(draft.reasoning_effort) {
                            Text(reasoningLevelLabel(draft.reasoning_effort) + L("（原配置）", " (stored)")).tag(draft.reasoning_effort)
                        }
                        ForEach(reasoning?.levels ?? [], id: \.self) { Text(reasoningLevelLabel($0)).tag($0) }
                    }
                } label: {
                    CrewdenRow(L("推理强度", "Reasoning effort"), subtitle: reasoningDisplay, symbol: "gauge.with.dots.needle.67percent", tone: .neutral) {
                        Image(systemName: "chevron.up.chevron.down").font(.caption).foregroundStyle(NanoTheme.accent)
                    }
                }
                .buttonStyle(.plain)
            } else {
                CrewdenKeyValueRow(label: L("推理强度", "Reasoning effort"), value: reasoningDisplay)
            }

            if !isExternalCli {
                CrewdenDivider()

                Button {
                    withAnimation(.easeInOut(duration: 0.16)) { showFallbacks.toggle() }
                } label: {
                    CrewdenRow(
                        L("备用模型", "Fallback models"),
                        subtitle: draft.model_fallbacks.isEmpty ? L("未设置", "None") : draft.model_fallbacks.map(modelLabel).joined(separator: " → "),
                        symbol: "arrow.triangle.branch",
                        tone: .neutral
                    ) {
                        HStack(spacing: 4) {
                            Text("\(draft.model_fallbacks.count)").font(.caption.monospacedDigit()).foregroundStyle(NanoTheme.muted)
                            Image(systemName: showFallbacks ? "chevron.up" : "chevron.down").font(.caption2.weight(.semibold)).foregroundStyle(NanoTheme.muted)
                        }
                    }
                }
                .buttonStyle(.plain)

                if showFallbacks {
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(Array(draft.model_fallbacks.enumerated()), id: \.offset) { index, model in
                            HStack(spacing: 8) {
                                Text("\(index + 1). " + modelLabel(model)).font(.caption.weight(.medium)).fixedSize(horizontal: false, vertical: true)
                                Spacer(minLength: 4)
                                Button { draft.model_fallbacks.swapAt(index, index - 1) } label: { Image(systemName: "arrow.up") }
                                    .buttonStyle(.crewdenChip).disabled(index == 0).accessibilityLabel(L("上移备用模型", "Move fallback up"))
                                Button { draft.model_fallbacks.remove(at: index) } label: { Image(systemName: "minus") }
                                    .buttonStyle(.crewdenChip).accessibilityLabel(L("移除备用模型", "Remove fallback"))
                            }
                        }
                        let candidates = models.filter {
                            $0.name != (draft.default_model.isEmpty ? capabilities?.platform_default_model : draft.default_model)
                                && !draft.model_fallbacks.contains($0.name)
                        }
                        Menu {
                            ForEach(candidates) { model in
                                Button(model.displayLabel) { draft.model_fallbacks.append(model.name) }
                            }
                        } label: {
                            Label(L("添加备用模型", "Add fallback model"), systemImage: "plus")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(NanoTheme.accent)
                                .padding(.horizontal, 12)
                                .padding(.vertical, 7)
                                .background(NanoTheme.softAccent, in: Capsule())
                        }
                        .disabled(capabilities == nil || candidates.isEmpty)
                    }
                    .padding(.horizontal, 14)
                    .padding(.bottom, 12)
                }

                CrewdenDivider()

                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 10) {
                        CrewdenIconBadge(symbol: "checkmark.shield", tone: .warm)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(L("操作审批", "Operation approval")).font(.subheadline.weight(.medium))
                            Text(L("下轮生效 · 节点默认：\(inherited)", "Next task · Node default: \(inherited)"))
                                .font(.caption).foregroundStyle(NanoTheme.muted)
                        }
                    }
                    CrewdenSegmentControl(
                        options: [
                            CrewdenSegmentOption(value: "", title: L("沿用节点", "Follow node")),
                            CrewdenSegmentOption(value: "cc", title: "CC"),
                            CrewdenSegmentOption(value: "codex", title: "Codex"),
                        ],
                        selection: $draft.approval_mode
                    )
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
            }
            if draft.work_mode != "single_thread" {
                CrewdenDivider()
                AgentWorkerPolicySection(
                    draft: $draft,
                    capabilities: capabilities,
                    client: client,
                    nodeID: selectedNode,
                    personal: false,
                    embeddedInCard: true,
                    onWorkersRefreshed: { refreshed in capabilities?.worker_runtimes = refreshed }
                )
            }
        }
    }
    private func openCreatedChat(_ agent: AgentConfig) async {
        openingChat = true; defer { openingChat = false }
        do {
            let user = await client.session.currentUser()
            guard let user else { return }
            let body: [String: JSONValue] = ["title": .string(agent.display_name), "type": .string("direct"), "participants": .array([.object(["type": .string("user"), "id": .string(user.id)]), .object(["type": .string("agent"), "id": .string(agent.agent_id)])])]
            let result: AgentChatCreated = try await client.send("/im/v1/conversations", body: body)
            dismiss()
            openURL(client.baseURL.appendingPathComponent("chat").appendingPathComponent(result.id))
        } catch { self.error = agentError(error) }
    }
    private func changeCapabilities(_ actions: [CapabilityAction]) {
        capabilityToast = nil
        guard let capabilities else { return }
        if let block = draft.changeCapabilities(actions, capabilities: capabilities).first {
            capabilityToast = .init(text: block.message, anchor: block.target.kind + ":" + block.target.name)
        } else {
            selectionEdited = true
            if draft.work_mode == "global", let toggle = actions.last(where: { $0.kind == "feature" && $0.name == "proactive_planning" }) {
                proactiveDisabledInGlobal = !toggle.enabled
            }
            draft.tool_allowlist = draft.sanitizeStaticTools(personal: false, capabilities: capabilities)
        }
    }
    private func loadNodes() async {
        directory.beginRead()
        do {
            let snapshot: [AgentNode] = try await client.get("/im/v1/nodes")
            guard !Task.isCancelled else { return }
            directory.finishRead(snapshot)
            if selectedNode.isEmpty || !nodes.contains(where: { $0.id == selectedNode }) {
                selectedNode = nodeID.flatMap { requested in nodes.first { $0.id == requested }?.id }
                    ?? nodes.first { $0.status == "online" }?.id ?? nodes.first?.id ?? ""
            }
            nodesError = nil
        } catch {
            guard !Task.isCancelled else { return }
            directory.failedRead(error)
            nodesError = agentError(error)
        }
    }
    private func loadCapabilities() async {
        let requested = selectedNode
        capabilities = nil
        catalogError = nil
        guard nodeOnline, !requested.isEmpty else { return }
        do {
            let value: AgentCapabilities = try await client.get("/im/v1/nodes/\(agentSegment(requested))/capabilities")
            guard !Task.isCancelled, requested == selectedNode, nodeOnline else { return }
            let changed = hasEdits
            if let previous = draftCatalogNode, previous != requested {
                selectionEdited = false
                draft.worker_policy = nil
                draft.skills = []
                draft.skills_selection_mode = "explicit_denylist"
                proactiveDisabledInGlobal = false
            }
            draft.applyCreationCapabilities(value, preserveSelection: selectionEdited)
            draftCatalogNode = requested
            capabilities = value
            if !changed { initialDraft = draft }
        } catch {
            if !Task.isCancelled, requested == selectedNode { catalogError = agentError(error) }
        }
    }
    private func create(confirmed: Bool) async {
        let trimmedID = draft.agent_id.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmedID.range(of: "^[a-z0-9_-]+$", options: .regularExpression) != nil else { error = L("Agent ID 仅允许小写字母、数字、下划线和短横线。", "Agent ID accepts lowercase letters, digits, underscores, and hyphens only."); return }
        draft.agent_id = trimmedID
        if customWorkspace {
            draft.workspace_root = draft.workspace_root.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        busy = true; error = nil; defer { busy = false }
        do {
            var payload = draft.payload(creating: true, customWorkspace: customWorkspace, confirmed: confirmed, capabilities: capabilities)
            payload["avatar_variant"] = .number(Double(selectedVariant))
            created = try await client.send("/im/v1/nodes/\(agentSegment(selectedNode))/agents", body: payload)
        }
        catch {
            if let api = error as? APIError, api.code == "workspace_confirmation_required" { confirmWorkspace = true }
            else if let api = error as? APIError, api.code == "role_conflict" { self.error = L("这个工作区已有不同的角色约定。清空初始角色可保留现有约定，或选择另一个工作区。", "This workspace already has a different role agreement. Leave the initial role empty to keep it, or choose another workspace.") }
            else { self.error = agentError(error) }
            if (error as? APIError)?.code == "config_apply_pending" || !(error is APIError) { pending = true }
        }
    }
    private func reconcile() async {
        busy = true; defer { busy = false }
        do { let value: AgentConfig = try await client.get(agentPath(draft.agent_id) + "/config"); created = value; pending = false; error = nil }
        catch { self.error = agentError(error) }
    }
    private func loadPreview() async {
        busy = true; defer { busy = false }
        do { preview = try await client.send("/im/v1/nodes/\(agentSegment(selectedNode))/prompt-preview", body: draft.previewPayload(capabilities: capabilities, creating: true, customWorkspace: customWorkspace)) }
        catch { self.error = agentError(error) }
    }
}

extension AgentDraft {
    mutating func applyCreationCapabilities(_ value: AgentCapabilities, preserveSelection: Bool) {
        let availableModels = Set(value.models.map(\.name))
        if !default_model.isEmpty, !availableModels.contains(default_model) {
            default_model = ""
            reasoning_effort = ""
        }
        model_fallbacks.removeAll { !availableModels.contains($0) }
        if preserveSelection {
            fixed_tools = value.fixed_tools ?? []
            let availableTools = Set(value.tools.map(\.name))
            tool_allowlist = sanitizeStaticTools(capabilities: value).filter(availableTools.contains)
            let availableFeatures = Set(value.featuresForMode(mode: work_mode).map(\.key))
            features = features.filter { availableFeatures.contains($0.key) }
            let availableSkills = Set(value.skills.map(\.name))
            skills.removeAll { !availableSkills.contains($0) }
        } else {
            tool_allowlist = value.tools.filter { $0.default_on == true && $0.source_group != "workspace" }.map(\.name)
            initializeCapabilities(value)
        }
    }
}

extension AgentPrompt: Identifiable { var id: String { prompt } }
struct AgentTextSheet: View {
    let title: String; let text: String; var preview = false
    @Environment(\.dismiss) private var dismiss
    @State private var copied = false
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if preview { Text(L("当前草稿的稳定提示词；不包含角色约定、群聊、心跳及本轮运行时上下文。", "Stable prompt for the current draft; excludes role agreement, group, heartbeat, and current-turn runtime context.")).font(.callout).foregroundStyle(.secondary) }
                    Text(text.isEmpty ? L("文件不存在或内容为空", "The file is absent or empty") : text).font(.system(.body, design: .monospaced)).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                }.padding()
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if !text.isEmpty {
                    ToolbarItem(placement: .topBarLeading) {
                        Button(copied ? L("已复制", "Copied") : L("复制", "Copy")) {
                            UIPasteboard.general.string = text
                            copied = true
                            Task {
                                try? await Task.sleep(for: .seconds(1.5))
                                copied = false
                            }
                        }
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(L("完成", "Done")) { dismiss() }
                }
            }
        }
    }
}

/// Distinguish a saved-state conflict from a node availability precondition.
func isAgentStateConflict(_ error: Error) -> Bool {
    guard let failure = error as? APIError else { return false }
    return failure.status == 409 && failure.code != "agent_node_offline"
}

func agentError(_ error: Error) -> String {
    if let error = error as? APIError {
        if error.code == "config_apply_pending" { return L("已提交，等待节点确认。请重读状态，勿重复保存。", "Submitted; waiting for the node. Reload status before saving again.") }
        if error.code == "agent_node_offline" { return L("所属节点离线，草稿已保留，请恢复连接后重试。", "The node is offline. Your draft is preserved; reconnect before trying again.") }
        if error.status == 409 { return L("状态冲突；草稿已保留，请重读并核对。", "State conflict; draft preserved. Reload and review.") + "\n" + error.detail }
        if error.status == 403 || error.status == 404 { return L("当前账号无法访问，或资源已移除。", "This account cannot access the resource, or it was removed.") + "\n" + error.detail }
    }
    return error.localizedDescription
}
