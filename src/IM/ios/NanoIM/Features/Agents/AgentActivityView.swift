import SwiftUI

/// Pure presentation helpers for the chat Work activity sheet so headline consistency and
/// dynamic detent sizing can be verified directly in unit tests.
enum AgentActivityPresentation {
    static let compactHeight: CGFloat = 184
    static let defaultMaxCompactHeight: CGFloat = 460
    static let bottomChromePadding: CGFloat = 12

    /// Produce a self-consistent headline that reflects confirmed background delegated work
    /// instead of contradicting "1 in progress" with "The assistant is idle".
    static func headline(for page: AgentActivityPage, inOverview: Bool = false) -> String {
        switch page.displayStatus {
        case .deleted:
            return L("Agent 已删除", "Agent deleted")
        case .disabled:
            return L("已停用", "Disabled")
        case .stopping:
            return L("正在停用", "Stopping")
        case .offline:
            return L("节点离线，暂时看不到近况", "Node offline. Activity is unavailable.")
        case .degraded:
            if page.main_execution == "running", page.progress?.retry != nil {
                return L("正在重试", "Retrying")
            }
            return L("运行异常", "Degraded")
        case .online:
            switch page.main_execution {
            case "idle":
                if page.confirmedChildren && (inOverview || page.showsAvatarCollaboration) {
                    if (page.waiting_permission_count ?? 0) > 0 {
                        return L("有协作等待授权", "Delegated work awaits permission")
                    }
                    if (page.running_count ?? 0) > 0 {
                        return L("后台有工作在进行", "Working in the background")
                    }
                    return L("现在有空，可以聊聊", "Free for a chat")
                }
                return L("助手当前空闲", "The assistant is idle")
            case "running":
                if page.progress?.retry != nil { return L("正在重试", "Retrying") }
                return L("正在处理工作", "Working on a task")
            case "waiting_permission":
                return L("需要授权才能继续", "Waiting for permission to continue")
            case "unknown":
                return L("暂时看不到近况", "Activity is unavailable")
            default:
                return agentWorkStatus(page.main_execution)
            }
        }
    }

    /// Map measured inner content height to a content-hugging sheet height or `.large` overflow.
    static func fittedSizing(
        contentHeight: CGFloat,
        maxCompactHeight: CGFloat = defaultMaxCompactHeight,
        isAccessibilitySize: Bool = false
    ) -> (height: CGFloat, expandToLarge: Bool) {
        if isAccessibilitySize {
            return (maxCompactHeight, true)
        }
        let target = ceil(contentHeight + bottomChromePadding)
        if target > maxCompactHeight {
            return (maxCompactHeight, true)
        }
        return (max(compactHeight, target), false)
    }
}

/// Lightweight activity opened from a chat avatar. Full records load on navigation.
struct AgentActivityView: View {
    let client: IMClient
    let user: AuthUser
    let contact: Contact
    let canManage: Bool
    var showMessageAction = true
    let onOpenChat: @MainActor (String) -> Void
    static let compactDetent = PresentationDetent.height(AgentActivityPresentation.compactHeight)
    @Binding var detent: PresentationDetent
    @Binding var fittedSheetHeight: CGFloat
    @Binding var expandToLarge: Bool
    @Binding var isSummaryVisible: Bool
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.teamDiscoveryEnabled) private var teamDiscoveryEnabled
    private var agentID: String { contact.agent_id ?? contact.id }
    private var path: String { agentPath(agentID) + "/work/activity" }
    @State private var liveContact: Contact?
    @State private var page: AgentActivityPage?
    @State private var sessions: [AgentActivitySession] = []
    @State private var cursor: String?
    @State private var expanded = true
    @State private var paging = false
    @State private var dmBusy = false
    @State private var dmError = false
    @State private var error: String?
    @State private var measuredContentHeight: CGFloat = AgentActivityPresentation.compactHeight

    @Environment(\.dismiss) private var dismiss

    private var effectiveContact: Contact { liveContact ?? contact }
    private var effectiveDisplayStatus: AgentDisplayStatusContract {
        resolveAgentDisplayStatus(
            nodeStatus: page?.node_connection_state ?? effectiveContact.status,
            healthState: page?.health?.state ?? effectiveContact.health?.state,
            lifecycleDisabled: (page?.lifecycle_disabled ?? effectiveContact.lifecycle_disabled) == true,
            lifecycleStopping: (page?.lifecycle_stopping ?? effectiveContact.lifecycle_stopping) == true,
            isDeleted: false,
            runtimeUnavailable: effectiveContact.runtime_unavailable == true
        )
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                HStack(alignment: .center, spacing: 10) {
                    AvatarView(id: .contact(effectiveContact), size: 70, presence: resolveAgentAvatarDot(effectiveDisplayStatus))
                    VStack(alignment: .leading, spacing: 5) {
                        HStack(spacing: 6) {
                            Text(effectiveContact.display_name).font(.subheadline.weight(.medium)).foregroundStyle(.secondary)
                            if effectiveDisplayStatus == .disabled {
                                CrewdenStatusPill(text: L("已停用", "Disabled"), tone: .neutral)
                            }
                        }
                        ownerAttributionRow
                        if let page {
                            Text(error == nil ? AgentActivityPresentation.headline(for: page) : L("暂时无法更新近况", "Activity could not be refreshed")).font(.title3.bold()).fixedSize(horizontal: false, vertical: true)
                        } else if error == nil {
                            ProgressView(L("正在查看近况…", "Checking activity…")).font(.footnote)
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading)
                    Button { dismiss() } label: {
                        Image(systemName: "xmark").font(.subheadline.weight(.semibold))
                            .frame(width: 32, height: 32).background(NanoTheme.canvas, in: Circle())
                            .frame(width: 44, height: 44)
                    }.accessibilityLabel(L("关闭", "Close"))
                }
                if let signature = effectiveContact.visibleSignature { AgentSignatureLine(text: signature) }
                NavigationLink {
                    AgentProfileView(client: client, user: user, contact: effectiveContact, onOpenChat: onOpenChat)
                        .onAppear { enterSecondaryView() }
                } label: {
                    Label(L("查看主页", "View profile"), systemImage: "person.crop.circle")
                        .font(.subheadline.weight(.medium)).foregroundStyle(NanoTheme.accent)
                }
                if let error {
                    ErrorNotice(message: error)
                    Button(L("重试", "Retry")) { Task { await refresh() } }
                        .buttonStyle(.crewdenSecondary)
                }
                if let page, effectiveDisplayStatus == .degraded,
                   error == nil, page.main_execution == "running",
                   let progress = page.progress, progress.retry != nil,
                   let detail = progress.activityDetail(now: progress.server_ms) {
                    Text(detail).font(.subheadline).foregroundStyle(NanoTheme.warmText)
                }
                if let page, effectiveDisplayStatus == .online {
                    if error == nil, page.main_execution == "running", let progress = page.progress,
                       let detail = progress.activityDetail(now: progress.server_ms) {
                        Text(detail).font(.subheadline)
                            .foregroundStyle(progress.retry == nil ? NanoTheme.muted : NanoTheme.warmText)
                    }
                    if page.node_connection_state == "online", ["running", "waiting_permission"].contains(page.main_execution), let tool = page.latest_tool {
                        Label([tool.label ?? tool.name, tool.status.map(agentWorkStatus)].compactMap { $0 }.joined(separator: " · "),
                              systemImage: "wrench.and.screwdriver").font(.subheadline)
                    }
                    if page.showsAvatarCollaboration, page.confirmedChildren, let running = page.running_count, let waiting = page.waiting_permission_count {
                        if running + waiting > 0 {
                            DisclosureGroup(isExpanded: $expanded) {
                                VStack(alignment: .leading, spacing: 8) {
                                    ForEach(sessions) { session in
                                        if session.canOpenRecords {
                                            NavigationLink {
                                                AgentWorkView(client: client, agentID: agentID, canManage: canManage, onOpenChat: onOpenChat, sessionID: session.id)
                                                    .onAppear { enterSecondaryView() }
                                            } label: { sessionLabel(session) }
                                        } else {
                                            NavigationLink {
                                                AgentDelegationView(client: client, agentID: agentID, canManage: canManage, onOpenChat: onOpenChat)
                                                    .navigationTitle(L("派工关系", "Delegations")).onAppear { enterSecondaryView() }
                                            } label: { sessionLabel(session) }
                                        }
                                    }
                                    if cursor != nil {
                                        Button {
                                            Task { await loadMore() }
                                        } label: {
                                            HStack(spacing: 6) {
                                                if paging { ProgressView().controlSize(.mini) }
                                                Text(L("查看更多", "Show more"))
                                            }
                                        }
                                        .buttonStyle(.crewdenChip)
                                        .disabled(paging)
                                    }
                                }.frame(maxWidth: .infinity, alignment: .leading).padding(.top, 8)
                            } label: {
                                Text([running > 0 ? L("\(running) 项协作进行中", "\(running) in progress") : nil,
                                      waiting > 0 ? L("\(waiting) 项待授权", "\(waiting) awaiting permission") : nil]
                                    .compactMap { $0 }.joined(separator: " · ")).font(.subheadline.weight(.medium))
                            }
                        }
                    } else if page.showsAvatarCollaboration && page.node_connection_state == "online" {
                        Text(page.record_sync_state == "catching_up" ? L("正在同步协作进度…", "Syncing delegated work…") : L("协作进度暂未确认", "Delegated work status is unavailable"))
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                }
                if dmError {
                    Text(L("无法打开私聊，请重试。", "Couldn’t open direct chat. Try again."))
                        .font(.footnote).foregroundStyle(.red)
                }
                if page != nil || error != nil || (showMessageAction && effectiveDisplayStatus != .disabled) {
                    VStack(spacing: 10) {
                        if showMessageAction && effectiveDisplayStatus != .disabled {
                            Button {
                                dmBusy = true; dmError = false
                                Task {
                                    defer { dmBusy = false }
                                    do { try await client.message(effectiveContact, from: user, open: onOpenChat) }
                                    catch { dmError = true }
                                }
                            } label: {
                                Label(L("发消息", "Message"), systemImage: "message.fill")
                            }
                            .buttonStyle(.crewdenHeroFull)
                            .disabled(dmBusy)
                        }
                        if page != nil || error != nil {
                            HStack(spacing: 10) {
                                NavigationLink {
                                    AgentWorkView(client: client, agentID: agentID, canManage: canManage, onOpenChat: onOpenChat, displayName: effectiveContact.display_name)
                                        .onAppear { enterSecondaryView() }
                                } label: {
                                    Label(L("查看工作记录", "View work records"), systemImage: "clock.arrow.circlepath")
                                        .font(.headline).frame(maxWidth: .infinity, minHeight: 48)
                                        .foregroundStyle(showMessageAction && effectiveDisplayStatus != .disabled ? NanoTheme.ink : NanoTheme.accentForeground)
                                        .background(showMessageAction && effectiveDisplayStatus != .disabled ? NanoTheme.canvas : NanoTheme.accent, in: Capsule())
                                        .overlay {
                                            if showMessageAction && effectiveDisplayStatus != .disabled {
                                                Capsule().strokeBorder(NanoTheme.border)
                                            }
                                        }
                                }
                                if canManage {
                                    NavigationLink {
                                        AgentConfigView(client: client, agentID: agentID, personal: effectiveContact.role == "personal", onDeleted: { dismiss() }).onAppear { enterSecondaryView() }
                                    } label: {
                                        Image(systemName: "gearshape").font(.title3).frame(width: 48, height: 48)
                                            .background(NanoTheme.surface, in: Circle())
                                            .overlay { Circle().strokeBorder(NanoTheme.border) }
                                            .accessibilityLabel(L("助手设置", "Assistant settings"))
                                    }
                                }
                            }
                        }
                    }
                }
            }
            .padding(.horizontal, 22).padding(.top, 26).padding(.bottom, 12)
            .onGeometryChange(for: CGFloat.self) { ceil($0.size.height) } action: { _, nextHeight in
                guard nextHeight > 0 else { return }
                measuredContentHeight = nextHeight
                syncSummaryDetent()
            }
        }
        .scrollBounceBehavior(.basedOnSize)
        .background {
            LinearGradient(colors: [Color("Butter").opacity(0.4), NanoTheme.surface, NanoTheme.surface], startPoint: .topLeading, endPoint: .bottomTrailing)
                .ignoresSafeArea()
        }.foregroundStyle(NanoTheme.ink).buttonStyle(.plain)
        .toolbar(.hidden, for: .navigationBar).toolbar(.hidden, for: .tabBar)
        .onAppear {
            isSummaryVisible = true
            syncSummaryDetent()
        }
        .onDisappear {
            isSummaryVisible = false
        }
        .onChange(of: typeSize) { _, _ in syncSummaryDetent() }
        .onReceive(NotificationCenter.default.publisher(for: .crewdenContactStatus)) { note in
            guard note.object as? IMClient === client,
                  let data = note.userInfo?["data"] as? JSONValue,
                  let map = data.objectValue,
                  map["agent_id"]?.stringValue == agentID else { return }
            liveContact = effectiveContact.applyingStatusEvent(map)
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.willResignActiveNotification)) { _ in
            page?.progress = nil
        }
        .workRefresh(client: client, agentID: agentID, every: 15) { await refresh() }
    }

    @ViewBuilder
    private var ownerAttributionRow: some View {
        let subtitle = contact.agentOwnershipSubtitle(for: user)
        if ChatIdentityPresentation.showsOwnerLink(for: contact, user: user, teamDiscoveryEnabled: teamDiscoveryEnabled),
           let ownerUID = contact.owner_user_id {
            NavigationLink {
                PersonProfileView(client: client, user: user, userID: ownerUID, onOpenChat: onOpenChat)
                    .onAppear { enterSecondaryView() }
            } label: {
                HStack(spacing: 3) {
                    Text(subtitle)
                    Image(systemName: "chevron.right").font(.caption2.weight(.semibold))
                }
                .font(.caption.weight(.medium))
                .foregroundStyle(NanoTheme.accent)
            }
        } else {
            Text(subtitle).font(.caption).foregroundStyle(NanoTheme.muted)
        }
    }

    private func enterSecondaryView() {
        isSummaryVisible = false
        detent = .large
    }

    private func syncSummaryDetent() {
        guard isSummaryVisible else { return }
        let sizing = AgentActivityPresentation.fittedSizing(
            contentHeight: measuredContentHeight,
            isAccessibilitySize: typeSize.isAccessibilitySize
        )
        let userDraggedLarge = !expandToLarge && detent == .large
        fittedSheetHeight = sizing.height
        expandToLarge = sizing.expandToLarge
        if !userDraggedLarge {
            detent = sizing.expandToLarge ? .large : .height(sizing.height)
        }
    }

    private func sessionLabel(_ session: AgentActivitySession) -> some View {
        HStack(spacing: 10) {
            if session.status == "running" {
                ProgressView()
                    .controlSize(.mini)
                    .tint(NanoTheme.accent)
                    .frame(width: 16, height: 16)
            } else if session.status == "waiting_permission" {
                Circle()
                    .fill(Color.orange)
                    .frame(width: 8, height: 8)
                    .frame(width: 16, height: 16)
            } else {
                Circle()
                    .fill(NanoTheme.muted.opacity(0.5))
                    .frame(width: 7, height: 7)
                    .frame(width: 16, height: 16)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(session.title ?? L("协作任务", "Delegated task"))
                    .font(.subheadline.weight(.medium))
                    .foregroundStyle(NanoTheme.ink)
                    .lineLimit(2)
                Text(agentWorkStatus(session.status))
                    .font(.caption)
                    .foregroundStyle(NanoTheme.muted)
            }
            Spacer(minLength: 8)
            Image(systemName: "chevron.right")
                .font(.caption.weight(.semibold))
                .foregroundStyle(NanoTheme.muted)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
        .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 12))
        .overlay {
            RoundedRectangle(cornerRadius: 12)
                .strokeBorder(NanoTheme.border.opacity(0.7), lineWidth: 0.5)
        }
        .contentShape(RoundedRectangle(cornerRadius: 12))
    }
    private func refresh() async {
        do {
            let next: AgentActivityPage = try await client.get(path)
            guard !Task.isCancelled else { return }
            if page?.revision != next.revision || page?.confirmedChildren != next.confirmedChildren {
                sessions = next.sessions
                cursor = next.next_cursor
            }
            page = next
            error = nil
        } catch {
            guard !Task.isCancelled else { return }
            if workAccessLost(error) { page = nil; sessions = []; cursor = nil }
            self.error = agentError(error)
        }
    }

    private func loadMore() async {
        guard let cursor, let revision = page?.revision, !paging else { return }
        paging = true
        defer { paging = false }
        do {
            let next: AgentActivityPage = try await client.get(path, query: IMQuery.workActivity(after_session: cursor))
            guard !Task.isCancelled, page?.confirmedChildren == true, page?.revision == revision else { return }
            guard next.revision == revision else { await refresh(); return }
            let known = Set(sessions.map(\.id))
            sessions += next.sessions.filter { !known.contains($0.id) }
            self.cursor = next.next_cursor
            error = nil
        } catch {
            if workAccessLost(error) { page = nil; sessions = []; self.cursor = nil }
            self.error = agentError(error)
        }
    }
}

/// Resolve a historic delivery to its real execution before showing any turns.
struct AgentMessageWorkView: View {
    let client: IMClient
    let agentID: String
    let messageID: String
    let canManage: Bool
    let onOpenChat: @MainActor (String) -> Void
    @State private var focus: AgentWorkFocus?
    @State private var loaded = false
    @State private var error: String?
    var body: some View {
        Group {
            if let focus {
                AgentWorkView(client: client, agentID: agentID, canManage: canManage, onOpenChat: onOpenChat,
                              sessionID: focus.turn.session_id, focus: focus)
            } else {
                VStack(spacing: 12) {
                    if let error { ErrorNotice(message: error) }
                    else if loaded {
                        ContentUnavailableView(L("这条回复暂无工作记录", "No work record for this reply"), systemImage: "doc.text.magnifyingglass")
                    } else { ProgressView() }
                    if loaded { Button(L("重新查找", "Check again")) { Task { await resolve() } } }
                }.padding().navigationTitle(L("回复的工作记录", "Work for this reply"))
                .workRefresh(client: client, agentID: agentID, every: 15) { await resolve() }
            }
        }.toolbar(.hidden, for: .tabBar)
    }
    private func resolve() async {
        struct Reply: Decodable, IMHTTPReply {
            static let imReplies: Set<IMNativeOperation> = [.workFocus]
            let focus: AgentWorkFocus?
        }
        do {
            let response: Reply = try await client.get(agentPath(agentID) + "/work/focus", query: IMQuery.workFocus(message_id: messageID, catalog: "separate"))
            guard !Task.isCancelled else { return }
            focus = response.focus
            error = nil; loaded = true
        } catch {
            guard !Task.isCancelled else { return }
            if let api = error as? APIError, api.status == 410 {
                self.error = L("这条回复的执行记录已删除。", "The execution record for this reply was deleted.")
            } else { self.error = agentError(error) }
            loaded = true
        }
    }
}
