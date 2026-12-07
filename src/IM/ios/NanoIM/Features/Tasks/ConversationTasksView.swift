import SwiftUI

private struct ConversationTaskGraphTarget: Hashable, Identifiable {
    let graphID: String
    let scopeID: String?
    var id: String { graphID + ":" + (scopeID ?? "") }
}

private enum ConversationTaskScopeFilter: String, CaseIterable {
    case all
    case mine
}

/// Native conversation-scoped task list shared by the chat top-bar Sheet and `ChatInfoView`.
/// Does not wrap itself in a `NavigationStack`; callers provide the surrounding stack.
struct ConversationTasksView: View {
    let client: IMClient
    let conversationID: String
    var onReference: (String, String, String?) -> Void = { _, _, _ in }
    var onDismissSheet: (() -> Void)? = nil
    var onRevoked: (() -> Void)? = nil

    @State private var items: [TaskActivity] = []
    @State private var loaded = false
    @State private var loading = false
    @State private var error: String?
    @State private var canWrite = false
    @State private var creating = false
    @State private var filter: ConversationTaskScopeFilter = .all
    @State private var collapsed: Set<String> = conversationTaskInitialCollapsed
    @State private var panoramaTarget: ConversationTaskGraphTarget?

    private var allActiveCount: Int {
        items.filter { conversationTaskActiveStatuses.contains($0.status) }.count
    }

    private var mineActiveCount: Int {
        items.filter { $0.is_for_me == true && conversationTaskActiveStatuses.contains($0.status) }.count
    }

    private var groupedStatuses: [(status: String, items: [TaskActivity])] {
        let filtered = filter == .mine ? items.filter { $0.is_for_me == true } : items
        var buckets: [String: [TaskActivity]] = [:]
        for item in filtered {
            buckets[item.status, default: []].append(item)
        }
        return conversationTaskStatusOrder.compactMap { status in
            guard let list = buckets[status], !list.isEmpty else { return nil }
            let sorted = list.sorted { a, b in
                if a.updated_at != b.updated_at { return a.updated_at > b.updated_at }
                if a.graph_id != b.graph_id { return a.graph_id > b.graph_id }
                return a.node_id > b.node_id
            }
            return (status: status, items: sorted)
        }
    }

    var body: some View {
        List {
            Section {
                scopePicker
                    .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 16))
                    .listRowBackground(Color.clear)
            }

            if let error {
                Section {
                    VStack(alignment: .leading, spacing: 8) {
                        ErrorNotice(message: error)
                        Button(L("重试", "Retry")) { Task { await load() } }
                            .buttonStyle(.crewdenSecondary)
                    }
                    .listRowBackground(Color.clear)
                }
            }

            if loading && !loaded && items.isEmpty {
                Section {
                    HStack {
                        Spacer()
                        ProgressView(L("正在读取任务记录…", "Loading task records…"))
                        Spacer()
                    }
                    .padding(.vertical, 24)
                    .listRowBackground(Color.clear)
                }
            } else if groupedStatuses.isEmpty && loaded {
                Section {
                    VStack(spacing: 10) {
                        Image(systemName: "checklist")
                            .font(.title2)
                            .foregroundStyle(NanoTheme.muted)
                        Text(filter == .mine
                             ? L("当前没有与你相关的任务", "Nothing assigned to you here")
                             : L("本会话暂无任务", "No tasks in this conversation"))
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(NanoTheme.ink)
                        Text(filter == .mine
                             ? L("切换到「全部」查看本会话的其他协作进展。", "Switch to All to see other tasks moving in this conversation.")
                             : L("新建任务或在对话中请助手记录计划后，会集中显示在这里。", "Create a task here or ask an agent in chat to track work."))
                            .font(.caption)
                            .foregroundStyle(NanoTheme.muted)
                            .multilineTextAlignment(.center)
                        if filter == .all && canWrite {
                            Button(L("创建根任务", "Create task")) { creating = true }
                                .buttonStyle(.crewdenPrimary)
                                .padding(.top, 4)
                        }
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 28)
                    .listRowBackground(Color.clear)
                }
            } else {
                ForEach(groupedStatuses, id: \.status) { group in
                    let isCollapsed = collapsed.contains(group.status)
                    Section {
                        if !isCollapsed {
                            ForEach(group.items) { item in
                                NavigationLink {
                                    TaskDetailLoader(
                                        client: client,
                                        graphID: item.graph_id,
                                        nodeID: item.node_id,
                                        onReference: { chatID, text, threadRootID in
                                            onReference(chatID, text, threadRootID)
                                        },
                                        onOpenGraph: { graphID, scopeID in
                                            panoramaTarget = ConversationTaskGraphTarget(graphID: graphID, scopeID: scopeID)
                                        },
                                        showsDismissButton: false,
                                        actionConversationID: canWrite ? conversationID : nil
                                    )
                                } label: {
                                    taskRow(item)
                                }
                            }
                        }
                    } header: {
                        Button {
                            withAnimation(.easeInOut(duration: 0.16)) {
                                if isCollapsed { collapsed.remove(group.status) }
                                else { collapsed.insert(group.status) }
                            }
                        } label: {
                            HStack(spacing: 6) {
                                Circle()
                                    .fill(statusDotColor(group.status))
                                    .frame(width: 8, height: 8)
                                Text(taskStatus(group.status))
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(NanoTheme.muted)
                                Text("\(group.items.count)")
                                    .font(.caption2.monospacedDigit())
                                    .foregroundStyle(NanoTheme.muted.opacity(0.8))
                                Spacer()
                                Image(systemName: isCollapsed ? "chevron.right" : "chevron.down")
                                    .font(.caption2.weight(.semibold))
                                    .foregroundStyle(NanoTheme.muted.opacity(0.7))
                            }
                            .contentShape(Rectangle())
                            .textCase(nil)
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
        .nanoList()
        .navigationTitle(L("本会话任务", "Conversation tasks"))
        .navigationBarTitleDisplayMode(.inline)
        .navigationDestination(item: $panoramaTarget) { target in
            TaskGraphView(
                client: client,
                graphID: target.graphID,
                scopeID: target.scopeID,
                onReference: { chatID, text, threadRootID in
                    onReference(chatID, text, threadRootID)
                }
            )
        }
        .toolbar {
            if canWrite {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { creating = true } label: { Image(systemName: "plus") }
                        .accessibilityLabel(L("创建根任务", "Create root task"))
                }
            }
        }
        .sheet(isPresented: $creating) {
            NavigationStack {
                TaskEditorView(
                    client: client,
                    graph: nil,
                    node: nil,
                    parentID: nil,
                    conversationID: conversationID,
                    initialMode: "none",
                    actionConversationID: canWrite ? conversationID : nil
                ) {
                    creating = false
                    Task { await load() }
                }
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: .nanoTaskGraphChanged)) { note in
            guard (note.object as? IMClient) === client || note.object == nil else { return }
            Task { await load() }
        }
        .task(id: conversationID) {
            items = []
            loaded = false
            error = nil
            collapsed = conversationTaskInitialCollapsed
            await load()
        }
        .refreshable { await load() }
    }

    private var scopePicker: some View {
        HStack(spacing: 4) {
            scopeButton(
                .all,
                title: L("全部", "All"),
                count: allActiveCount
            )
            scopeButton(
                .mine,
                title: L("与我有关", "For me"),
                count: mineActiveCount
            )
        }
        .padding(3)
        .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .strokeBorder(NanoTheme.border, lineWidth: 1)
        )
    }

    private func scopeButton(_ scope: ConversationTaskScopeFilter, title: String, count: Int) -> some View {
        let active = filter == scope
        return Button {
            filter = scope
        } label: {
            HStack(spacing: 5) {
                Text(title)
                    .font(.caption.weight(.semibold))
                if count > 0 {
                    Text("\(count)")
                        .font(.caption2.weight(.bold).monospacedDigit())
                        .padding(.horizontal, 6)
                        .padding(.vertical, 1)
                        .background(
                            active ? NanoTheme.accent.opacity(0.14) : NanoTheme.border.opacity(0.55),
                            in: Capsule()
                        )
                        .foregroundStyle(active ? NanoTheme.accent : NanoTheme.muted)
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 7)
            .background(
                active ? NanoTheme.surface : Color.clear,
                in: RoundedRectangle(cornerRadius: 8, style: .continuous)
            )
            .foregroundStyle(active ? NanoTheme.ink : NanoTheme.muted)
        }
        .buttonStyle(.plain)
    }

    private func taskRow(_ item: TaskActivity) -> some View {
        let isSubtask = item.root_node_id != nil && item.node_id != item.root_node_id
        let progress = goalProgress(item)
        let hint = itemHint(item)
        return VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(item.title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(NanoTheme.ink)
                    .lineLimit(1)
                Spacer(minLength: 4)
                if let assignee = item.assignee {
                    Text(assignee.display_name ?? assignee.id)
                        .font(.caption)
                        .foregroundStyle(NanoTheme.muted)
                        .lineLimit(1)
                }
            }
            if isSubtask || progress != nil || (item.is_cross_chat == true && item.conversation != nil) {
                HStack(spacing: 6) {
                    if isSubtask {
                        Text(L("所属目标 · \(item.root_title)", "Goal · \(item.root_title)"))
                            .font(.caption)
                            .foregroundStyle(NanoTheme.muted)
                            .lineLimit(1)
                    } else if let progress {
                        Text(L("目标 · \(progress)", "Goal · \(progress)"))
                            .font(.caption2.weight(.semibold).monospacedDigit())
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 6))
                            .foregroundStyle(NanoTheme.muted)
                    }
                    if item.is_cross_chat == true, let origin = item.conversation?.title, !origin.isEmpty {
                        Text(L("来自 \(origin)", "From \(origin)"))
                            .font(.caption)
                            .foregroundStyle(NanoTheme.muted)
                            .lineLimit(1)
                    }
                }
            }
            if !hint.isEmpty {
                Text(hint)
                    .font(.caption)
                    .foregroundStyle(NanoTheme.muted)
                    .lineLimit(1)
            }
        }
        .padding(.vertical, 4)
    }

    private func goalProgress(_ item: TaskActivity) -> String? {
        guard let children = item.child_count, children > 0 else { return nil }
        let done = item.direct_counts?.done ?? 0
        let closed = item.direct_counts?.closed ?? 0
        let total = item.direct_counts?.total ?? children
        let denominator = total - closed > 0 ? total - closed : total
        return "\(done)/\(denominator)"
    }

    private func itemHint(_ item: TaskActivity) -> String {
        if item.status == "waiting", let reason = item.wait?.reason.trimmingCharacters(in: .whitespacesAndNewlines), !reason.isEmpty {
            return reason
        }
        if item.status == "proposed", let desc = item.description?.trimmingCharacters(in: .whitespacesAndNewlines), !desc.isEmpty {
            return desc.replacingOccurrences(of: "\n", with: " ")
        }
        return ""
    }

    private func statusDotColor(_ status: String) -> Color {
        switch status {
        case "proposed": return Color(red: 0.87, green: 0.66, blue: 0.16)
        case "doing": return Color(red: 0.18, green: 0.55, blue: 1.0)
        case "waiting": return Color(red: 0.88, green: 0.53, blue: 0.17)
        case "in_review": return Color(red: 0.54, green: 0.36, blue: 0.96)
        case "todo": return Color(red: 0.39, green: 0.45, blue: 0.55)
        case "done": return Color(red: 0.13, green: 0.63, blue: 0.42)
        default: return NanoTheme.muted
        }
    }

    private func load() async {
        loading = true
        defer { loading = false }
        do {
            let chat: Conversation = try await client.get("/im/v1/conversations/\(conversationID.pathComponent)")
            canWrite = chat.can_write != false && chat.dissolved_at == nil
            let page: ItemsPage<TaskActivity> = try await client.get("/im/v1/conversations/\(conversationID.pathComponent)/task-activity")
            items = page.items
            loaded = true
            error = nil
        } catch {
            let status = (error as? APIError)?.status ?? 0
            if status == 403 || status == 404 {
                items = []
                loaded = true
                self.error = nil
                onRevoked?()
                onDismissSheet?()
                return
            }
            self.error = error.localizedDescription
        }
    }
}

/// Presents the conversation tasks sheet and resets visibility on chat switch, revocation, or account switch.
struct ConversationTasksSheetModifier: ViewModifier {
    @Bindable var store: ChatStore
    let conversationID: String
    @Binding var isPresented: Bool
    let openChat: (String) -> Void

    func body(content: Content) -> some View {
        content
            .sheet(isPresented: $isPresented) {
                NavigationStack {
                    ConversationTasksView(
                        client: store.client,
                        conversationID: conversationID,
                        onReference: { id, text, threadRootID in
                            isPresented = false
                            store.prepareTaskReference(conversationID: id, text: text, threadRootID: threadRootID)
                            if id != conversationID { openChat(id) }
                        },
                        onDismissSheet: { isPresented = false },
                        onRevoked: { isPresented = false }
                    )
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button(L("关闭", "Close")) { isPresented = false }
                        }
                    }
                }
            }
            .onChange(of: conversationID) { _, _ in isPresented = false }
            .onChange(of: store.revokedChats) { _, revoked in
                if revoked.contains(conversationID) { isPresented = false }
            }
            .onChange(of: store.user.id) { _, _ in isPresented = false }
    }
}
