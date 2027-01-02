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
    @Environment(\.teamDiscoveryEnabled) private var teamDiscoveryEnabled
    @State private var showTeam = false
    @State private var search = ""
    @State private var creating = false
    @State private var openingChatAgentID: String?
    @State private var quickChatError: String?
    private var binding: NativePersonalAgentState.Binding? {
        guard personal?.creation == nil, let binding = personal?.binding,
              ["active", "unavailable"].contains(binding.status) else { return nil }
        return binding
    }
    private var searching: Bool { !search.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    private var team: Bool { teamDiscoveryEnabled && showTeam && !searching }
    private var regular: [Contact] {
        directory.items.filter {
            $0.agent_id != personal?.binding?.agent_id &&
            $0.inAgentDirectory(for: user, team: team, searching: searching && teamDiscoveryEnabled)
        }
    }
    private var groupTitle: String {
        if searching { return L("搜索结果", "Search results") }
        return team ? L("团队智能体", "Team agents") : L("我的智能体", "My agents")
    }
    private var personalMatches: Bool {
        guard let binding, !team else { return false }
        return directory.items.contains { $0.agent_id == binding.agent_id } || !searching || (binding.display_name + binding.agent_id + L("个人助手", "Personal assistant")).localizedCaseInsensitiveContains(search)
    }
    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 12) {
                NanoSearchField(text: $search, prompt: L("搜索名字、签名或管理人", "Search name, signature or manager"))
                if teamDiscoveryEnabled && !searching {
                    Picker(L("智能体", "Agents"), selection: $showTeam) {
                        Text(L("我的", "Mine")).tag(false)
                        Text(L("团队", "Team")).tag(true)
                    }.pickerStyle(.segmented)
                }
                CrewdenFeedbackBanner(error: directory.error, retryTitle: L("重试", "Retry")) {
                    Task { await load() }
                }
                CrewdenFeedbackBanner(error: quickChatError)
                if directory.loading && directory.items.isEmpty {
                    CrewdenLoadingCard(title: L("正在加载助手…", "Loading assistants…"))
                }
                CrewdenFeedbackBanner(error: team ? nil : personalError, retryTitle: L("重试读取个人助手", "Retry personal assistant")) {
                    Task { await loadPersonal() }
                }
                if let binding, personalMatches { personalEntry(binding) }
                if !team && !searching && personal != nil && binding == nil && personal?.creation == nil && personalError == nil {
                    CrewdenSection(L("个人助手", "Personal assistant")) {
                        NavigationLink {
                            PersonalAssistantSetup(client: client, user: user, openChat: onOpenChat)
                        } label: {
                            CrewdenRow(
                                L("创建个人助手", "Create personal assistant"),
                                subtitle: L("选择运行电脑、主引擎与名字，建立专属个人助手。", "Choose a computer, engine, and name to set up your personal assistant."),
                                symbol: "sparkles",
                                tone: .brand
                            ) {
                                Image(systemName: "chevron.right")
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(NanoTheme.muted)
                            }
                        }
                        .buttonStyle(.plain)
                    }
                }
                if !team && !searching && personal?.creation != nil {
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
                let regular = self.regular
                if !regular.isEmpty {
                    CrewdenSection(groupTitle, trailing: directory.nextCursor == nil ? "\(regular.count)" : "\(regular.count)+") {
                        ForEach(Array(regular.enumerated()), id: \.element.id) { index, contact in
                            if index > 0 { CrewdenDivider(inset: 70) }
                            crewCardRow(contact)
                        }
                    }
                } else if !directory.loading && !personalMatches && (team || searching || personal?.creation == nil) && directory.error == nil && directory.nextCursor == nil {
                    CrewdenSection(contentPadding: EdgeInsets(top: 18, leading: 16, bottom: 18, trailing: 16)) {
                        VStack(spacing: 10) {
                            CrewdenIconBadge(symbol: search.isEmpty ? "person.2.fill" : "magnifyingglass", tone: .brand, size: 42)
                            Text(searching ? L("没有找到智能体", "No matching agents") :
                                 team ? L("还没有可用的团队智能体", "No team agents available") : L("你还没有智能体", "You have no agents yet"))
                                .font(.headline)
                            if !searching && !team {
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
                            Text(directory.loading ? L("加载中…", "Loading…") : L("加载更多", "Load more"))
                        }
                    }
                    .buttonStyle(.crewdenSecondaryFull)
                    .disabled(directory.loading)
                    .task(id: [String(team), directory.nextCursor ?? ""]) {
                        // A whole server page may belong to the other group.
                        if regular.isEmpty && directory.error == nil { await directory.more(client, kind: "agent") }
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 10)
            .padding(.bottom, 24)
        }
        .background(NanoTheme.canvas).foregroundStyle(NanoTheme.ink)
        .scrollDismissesKeyboard(.interactively)
        .nanoRootTitle(L("智能体", "Agents"))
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
        .onReceive(NotificationCenter.default.publisher(for: .crewdenContactsInvalidated)) { note in
            guard note.object as? IMClient === client else { return }
            Task { await loadPersonal() }
        }
        .onReceive(NotificationCenter.default.publisher(for: .crewdenContactStatus)) { note in
            guard note.object as? IMClient === client,
                  let data = note.userInfo?["data"] as? JSONValue,
                  let paAgentID = personal?.binding?.agent_id,
                  data["agent_id"].stringValue == paAgentID,
                  data["runtime_unavailable"] != .null else { return }
            Task { await loadPersonal() }
        }
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            repeat { await loadPersonal(); try? await Task.sleep(for: .seconds(3)) } while !Task.isCancelled
        }
    }

    private func personalEntry(_ assistant: NativePersonalAgentState.Binding) -> some View {
        let contact = directory.items.first { $0.agent_id == assistant.agent_id }
        let bindingUnavailable = assistant.status == "unavailable"
        let paStatus: AgentDisplayStatusContract? = {
            if let contact {
                return resolveAgentDisplayStatus(
                    nodeStatus: contact.status,
                    healthState: contact.health?.state,
                    lifecycleDisabled: contact.lifecycle_disabled == true,
                    lifecycleStopping: contact.lifecycle_stopping == true,
                    isDeleted: false,
                    runtimeUnavailable: contact.runtime_unavailable ?? bindingUnavailable
                )
            }
            return bindingUnavailable ? .offline : nil
        }()
        let paAvatarDot = paStatus.flatMap(resolveAgentAvatarDot)
        return HStack(spacing: 8) {
            NavigationLink {
                BoundAssistantProfile(client: client, user: user, agentID: assistant.agent_id, onOpenChat: onOpenChat)
            } label: {
                HStack(spacing: 12) {
                    AvatarView(id: .personal(assistant), size: 46, presence: paAvatarDot)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(L("我的个人助手", "My personal assistant"))
                            .font(.caption.weight(.semibold)).foregroundStyle(NanoTheme.accent)
                        HStack(spacing: 6) {
                            Text(assistant.display_name).font(.headline).foregroundStyle(NanoTheme.ink).lineLimit(1)
                            if paStatus == .disabled {
                                CrewdenStatusPill(text: L("已停用", "Disabled"), tone: .neutral)
                            }
                        }
                        if let scope = scopeTag(assistant.collaboration_scope) {
                            CrewdenStatusPill(text: scope.title, tone: scope.tone)
                        }
                    }
                    Spacer(minLength: 0)
                }.contentShape(Rectangle())
            }
            .accessibilityAction(named: L("发消息", "Message")) {
                if let chat = assistant.conversation_id { onOpenChat(chat) }
            }
            NavigationLink {
                PersonalAgentManagementView(client: client, agentID: assistant.agent_id)
            } label: {
                Image(systemName: "gearshape").foregroundStyle(NanoTheme.accent)
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .accessibilityLabel(L("管理设置与观察范围", "Manage settings & scope"))
            .accessibilityIdentifier("personal-agent-settings")
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 14).padding(.vertical, 12)
        .background(NanoTheme.softAccent.opacity(0.75), in: RoundedRectangle(cornerRadius: 18))
        .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(NanoTheme.accent.opacity(0.18), lineWidth: 1) }
    }

    private func crewCardRow(_ contact: Contact) -> some View {
        let id = contact.agent_id ?? contact.user_id
        let owned = contact.isManaged(by: user)
        let isOpening = openingChatAgentID == id
        let subtitleParts: [String] = {
            var parts: [String] = []
            if !owned, let owner = contact.owner_display_name, !owner.isEmpty {
                parts.append(owner)
            }
            if owned, let node = contact.node_name, !node.isEmpty {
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
                    AvatarView(id: .contact(contact), size: 36, presence: contact.avatarDotStatus)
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
                    if let signature = contact.visibleSignature {
                        Text(signature).font(.subheadline).foregroundStyle(NanoTheme.muted).lineLimit(1)
                    }
                    if !subtitleParts.isEmpty {
                        Text(subtitleParts.joined(separator: " · "))
                            .font(.caption)
                            .foregroundStyle(NanoTheme.muted)
                            .lineLimit(1)
                    }
                    if contact.displayStatus == .disabled { CrewdenStatusPill(text: L("已停用", "Disabled"), tone: .neutral) }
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
            try await client.message(contact, from: user, open: onOpenChat)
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
        var binding_id: String? = nil
        var agent_id: String; var display_name: String; var status: String
        var node_id: String?; var conversation_id: String?; var avatar_variant: Int?; var collaboration_scope: String?
        var main_runtime: String?
    }
}

/// The binding may be available before its contact has appeared in a directory page.
private struct BoundAssistantProfile: View {
    let client: IMClient
    let user: AuthUser
    let agentID: String
    let onOpenChat: @MainActor (String) -> Void
    @State private var contact: Contact?
    @State private var failed = false
    @State private var retry = 0

    var body: some View {
        Group {
            if let contact {
                AgentProfileView(client: client, user: user, contact: contact, onOpenChat: onOpenChat)
            } else if failed {
                Button(L("个人助手暂时不可用，点击重试", "Personal assistant unavailable. Try again.")) { retry += 1 }
            } else { ProgressView() }
        }
        .task(id: retry) {
            failed = false
            do {
                let resolved = try await client.agentContact(id: agentID)
                guard await client.session.currentUser()?.id == user.id, !Task.isCancelled else { return }
                if let resolved, resolved.role == "personal", resolved.isManaged(by: user) { contact = resolved }
                else { failed = true }
            } catch { if !Task.isCancelled { failed = true } }
        }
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
    @State private var lifecycle = AgentLifecycleStore()
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var typeSize
    private var shownContact: Contact { refreshedContact ?? contact }
    private var agentID: String { shownContact.agent_id ?? shownContact.user_id }
    private var owned: Bool { shownContact.isManaged(by: user) }
    private var isPersonal: Bool { shownContact.role == "personal" }
    @Environment(\.teamDiscoveryEnabled) private var teamDiscoveryEnabled
    var body: some View {
        CrewdenFormPage(spacing: 18) {
            header
            if let error { ErrorNotice(message: error) }
            if let statusError { Text(statusError).font(.footnote).foregroundStyle(.secondary) }
            if shownContact.offersWork(to: user) {
                AgentOverviewActivity(client: client, agentID: agentID, owned: owned,
                                      name: shownContact.display_name, onOpenChat: onOpenChat)
            }
            if owned && isPersonal && teamDiscoveryEnabled {
                AgentOverviewGuardrail(client: client, agentID: agentID)
            }
            if owned {
                AgentOverviewPlans(client: client, agentID: agentID)
                management
            }
            details
        }
            .agentLifecycleSync(store: lifecycle, client: client, agentID: agentID, enabled: owned)
            .agentLifecycleDialog(store: lifecycle, client: client, agentID: agentID, canManage: owned, displayName: shownContact.display_name, online: shownContact.deviceConnectivity == .online)
            .navigationTitle(owned ? L("概览", "Overview") : L("智能体资料", "Agent profile"))
            .navigationBarTitleDisplayMode(.inline).toolbar(.hidden, for: .tabBar)
            .toolbar {
                if owned {
                    ToolbarItem(placement: .topBarTrailing) {
                        NavigationLink {
                            AgentConfigView(client: client, agentID: agentID, personal: isPersonal,
                                            onDeleted: { deleted = true },
                                            onOpenChat: onOpenChat, onArrange: { await openChat() })
                        } label: { Image(systemName: "gearshape") }
                        .accessibilityLabel(L("助手设置", "Assistant settings"))
                    }
                }
            }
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
            .onReceive(NotificationCenter.default.publisher(for: .crewdenContactStatus)) { note in
                guard note.object as? IMClient === client,
                      let data = note.userInfo?["data"] as? JSONValue,
                      let map = data.objectValue,
                      map["agent_id"]?.stringValue == agentID else { return }
                refreshedContact = shownContact.applyingStatusEvent(map)
            }
            .onReceive(NotificationCenter.default.publisher(for: .crewdenAgentLifecycleChanged)) { note in
                guard note.object as? IMClient === client,
                      let snapshot = note.agentLifecycleSnapshot,
                      snapshot.agent_id == agentID else { return }
                var updated = shownContact
                let flags = snapshot.lifecycleFlags
                updated.lifecycle_disabled = flags.disabled
                updated.lifecycle_stopping = flags.stopping
                refreshedContact = updated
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
                        guard await client.session.currentUser()?.id == user.id, !Task.isCancelled, owner == contactRevision else { return }
                        refreshedContact = current; statusError = nil
                        awaitingVisibility = false
                    } catch let failure as APIError where [401, 403, 404].contains(failure.status) {
                        guard !Task.isCancelled, owner == contactRevision else { return }
                        awaitingVisibility = true
                        dismiss()
                        return
                    } catch is CancellationError { return } catch { statusError = L("状态更新失败，显示最后已知信息。", "Status update failed. Showing last known information.") }
                    try? await Task.sleep(for: .seconds(3))
                } while !Task.isCancelled
            }
    }
    private var header: some View {
        let lifecycleFlags: (disabled: Bool, stopping: Bool) = {
            if owned, let snapshot = lifecycle.state, !lifecycle.readFailed {
                return snapshot.lifecycleFlags
            }
            return (shownContact.lifecycle_disabled == true, shownContact.lifecycle_stopping == true)
        }()
        let displayStatus = resolveAgentDisplayStatus(
            nodeStatus: shownContact.status,
            healthState: shownContact.health?.state,
            lifecycleDisabled: lifecycleFlags.disabled,
            lifecycleStopping: lifecycleFlags.stopping,
            isDeleted: false,
            runtimeUnavailable: shownContact.runtime_unavailable == true
        )
        let deviceStatus = shownContact.deviceConnectivity
        let online = deviceStatus == .online
        let deviceAttribution = owned
            ? deviceConnectivityAttribution(nodeName: shownContact.node_name, status: deviceStatus)
            : nil
        return VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                AvatarView(id: .contact(shownContact), size: 58, presence: resolveAgentAvatarDot(displayStatus))
                    .padding(5)
                    .background(assistantPaper(agentID, shownContact.avatar_variant), in: RoundedRectangle(cornerRadius: 18))
                VStack(alignment: .leading, spacing: 5) {
                    Text(shownContact.display_name).font(.title2.bold())
                    HStack(spacing: 8) {
                        CrewdenStatusPill(
                            text: agentDisplayStatusLabel(displayStatus),
                            tone: agentDisplayStatusTone(displayStatus),
                            dot: agentDisplayStatusDotColor(displayStatus)
                        )
                    }
                    if let deviceAttribution {
                        Label(deviceAttribution, systemImage: "desktopcomputer")
                            .font(.caption)
                            .foregroundStyle(NanoTheme.muted)
                    }
                    if let owner = shownContact.owner_display_name {
                        Group {
                            if teamDiscoveryEnabled, let ownerID = shownContact.owner_user_id {
                                NavigationLink {
                                    PersonProfileView(client: client, user: user, userID: ownerID, onOpenChat: onOpenChat)
                                } label: {
                                    Label(owner, systemImage: "person").foregroundStyle(NanoTheme.accent)
                                }.accessibilityLabel(L("管理人，\(owner)", "Manager, \(owner)"))
                            } else {
                                Text(owner)
                            }
                        }.font(.subheadline).foregroundStyle(NanoTheme.muted)
                    }
                }
            }
            if let signature = shownContact.visibleSignature { AgentSignatureLine(text: signature).id(signature) }
            if typeSize.isAccessibilitySize {
                VStack(spacing: 10) {
                    Button { Task { await openChat() } } label: {
                        Label(L("发消息", "Message"), systemImage: "bubble.left.fill").frame(maxWidth: .infinity)
                    }.buttonStyle(.crewdenHeroFull).disabled(openingChat)
                    if owned {
                        AgentLifecycleBrakeButton(
                            store: lifecycle,
                            client: client,
                            agentID: agentID,
                            canManage: true,
                            online: online,
                            displayName: shownContact.display_name,
                            style: .header,
                            supportsRestart: isPersonal || shownContact.work_mode == "global"
                        )
                        .frame(maxWidth: .infinity, alignment: .trailing)
                    }
                }
            } else {
                HStack(spacing: 10) {
                    Button { Task { await openChat() } } label: {
                        Label(L("发消息", "Message"), systemImage: "bubble.left.fill").frame(maxWidth: .infinity)
                    }.buttonStyle(.crewdenHeroFull).disabled(openingChat)
                    if owned {
                        AgentLifecycleBrakeButton(
                            store: lifecycle,
                            client: client,
                            agentID: agentID,
                            canManage: true,
                            online: online,
                            displayName: shownContact.display_name,
                            style: .header,
                            supportsRestart: isPersonal || shownContact.work_mode == "global"
                        )
                    }
                }
            }
            if owned {
                AgentLifecycleFeedbackBanner(
                    store: lifecycle,
                    client: client,
                    agentID: agentID,
                    online: online,
                    showDisabledPill: false
                )
            }
        }.padding(.horizontal, 4)
    }

    private var management: some View {
        CrewdenSection {
            NavigationLink {
                AgentConfigView(client: client, agentID: agentID, personal: isPersonal, entry: .abilities,
                                onOpenChat: onOpenChat, onArrange: { await openChat() })
            } label: {
                CrewdenRow(L("能力", "Abilities"), subtitle: L("功能、技能与工具", "Features, skills and tools"), symbol: "sparkles", tone: .brand) {
                    Image(systemName: "chevron.right").font(.caption)
                }
            }
            CrewdenDivider(inset: 62)
            NavigationLink {
                AgentConfigView(client: client, agentID: agentID, personal: isPersonal, entry: .automation,
                                onOpenChat: onOpenChat, onArrange: { await openChat() })
            } label: {
                CrewdenRow(L("自动化", "Automation"), subtitle: L("定时任务与定期检查", "Scheduled jobs and check-ins"), symbol: "calendar.badge.clock", tone: .warm) {
                    Image(systemName: "chevron.right").font(.caption)
                }
            }
            if isPersonal {
                CrewdenDivider(inset: 62)
                NavigationLink {
                    PersonalAgentManagementView(client: client, agentID: agentID)
                } label: {
                    CrewdenRow(L("个人助手设置", "Personal assistant settings"), symbol: "person.crop.circle", tone: .brand) {
                        Image(systemName: "chevron.right").font(.caption)
                    }
                }
            }
        }.buttonStyle(.plain)
    }

    private var details: some View {
        DisclosureGroup(L("助手资料", "Assistant details")) {
            VStack(alignment: .leading, spacing: 12) {
                if owned, let computer = shownContact.node_name { LabeledContent(L("运行节点", "Node"), value: computer) }
                LabeledContent(L("助手 ID", "Assistant ID"), value: agentID).textSelection(.enabled)
                if let mode = shownContact.work_mode {
                    LabeledContent(L("工作模式", "Work mode"), value: mode == "global" ? L("全局模式", "Global") : L("单会话", "Single conversation"))
                }
            }.font(.subheadline).padding(.top, 8)
        }.padding(.horizontal, 4)
    }

    private func openChat() async {
        guard !openingChat else { return }
        error = nil
        openingChat = true; defer { openingChat = false }
        do {
            try await client.message(shownContact, from: user, open: onOpenChat)
        } catch { self.error = agentError(error) }
    }
}

extension Notification.Name {
    static let crewdenNodeStatusChanged = Notification.Name("Crewden.Node.StatusChanged")
}
