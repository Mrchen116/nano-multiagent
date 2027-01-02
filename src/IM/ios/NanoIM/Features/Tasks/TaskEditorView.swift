import SwiftUI

struct TaskEditorView: View {
    @Environment(\.avatarDirectory) private var avatarDirectory
    let client: IMClient
    let node: TaskNode?
    let parentID: String?
    let completed: () -> Void
    private let initialDraft: TaskDraft
    private let initialConversationID: String
    private let actionConversationID: String?
    @State private var baselineConversationID: String
    @State private var graph: TaskGraph?
    @State private var baseline: TaskNode?
    @State private var draft: TaskDraft
    @State private var parentMode = "dag"
    @State private var conversations: [Conversation] = []
    @State private var conversationsLoaded = false
    @State private var conversationID = ""
    @State private var participants: [ActorRef] = []
    @State private var error: String?
    @State private var busy = false
    @State private var needsRefresh = false
    @State private var cannotSave = false
    @State private var creationRefreshed = false
    @State private var comparison: TaskConflict?
    @State private var showingComparison = false
    @State private var showingStatus = false
    @State private var showingAssignee = false
    @State private var newChat = false
    @State private var chatError: String?
    @State private var showingConversation = false
    @State private var showingNote = false
    @State private var addingResult = false
    @State private var confirmLeave = false
    @State private var requestKey = UUID().uuidString
    @State private var submittedBody: [String: JSONValue]?
    @FocusState private var focusedField: String?
    @Environment(\.dismiss) private var dismiss

    init(client: IMClient, graph: TaskGraph?, node: TaskNode?, parentID: String?,
         conversationID: String? = nil, initialMode: String? = nil, actionConversationID: String? = nil, completed: @escaping () -> Void) {
        self.client = client; self.node = node; self.parentID = parentID; self.completed = completed
        self.actionConversationID = actionConversationID
        initialDraft = TaskDraft(node: node, defaultMode: initialMode ?? "none")
        initialConversationID = graph?.conversation.id ?? conversationID ?? ""
        _baselineConversationID = State(initialValue: initialConversationID)
        _graph = State(initialValue: graph); _baseline = State(initialValue: node)
        _draft = State(initialValue: initialDraft)
        _conversationID = State(initialValue: initialConversationID)
    }

    private var dirty: Bool { draft != initialDraft || conversationID != baselineConversationID || parentMode != "dag" }
    private var reworking: Bool { baseline?.status == "done" && draft.status == "doing" }
    private var showWaitingFields: Bool { node != nil && baseline?.status == "waiting" && draft.status == "waiting" }
    private var proposalIncomplete: Bool {
        guard draft.status == "proposed" else { return false }
        return draft.description.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private static func parseWaitDate(_ iso: String?) -> Date? {
        guard let iso, !iso.isEmpty else { return nil }
        let withFrac = ISO8601DateFormatter()
        withFrac.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let parsed = withFrac.date(from: iso) { return parsed }
        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]
        return plain.date(from: iso)
    }

    private static func formatWaitDate(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.string(from: date)
    }

    private var waitExpiresBinding: Binding<Date> {
        Binding(
            get: { Self.parseWaitDate(draft.waitExpiresAt) ?? Date().addingTimeInterval(24 * 3600) },
            set: { nextDate in
                draft.waitExpiresAt = Self.formatWaitDate(nextDate)
                draft.waitExpiresDirty = true
            }
        )
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                if let error { ErrorNotice(message: error) }
                if needsRefresh {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(L("草稿已保留", "Your draft is retained")).font(.headline)
                        Button(L("读取最新内容", "Read latest content")) { Task { await reload() } }.disabled(busy)
                    }
                }
                if creationRefreshed {
                    Text(L("已读取最新版本。输入已保留，请确认后再次保存。", "Latest version loaded. Your input is retained; review it and save again."))
                        .font(.subheadline).foregroundStyle(NanoTheme.accent)
                }
                if comparison != nil {
                    Button(L("继续确认更新", "Continue reviewing changes")) { focusedField = nil; showingComparison = true }.buttonStyle(.bordered)
                }
                VStack(alignment: .leading, spacing: 24) {
                    field(L("任务标题", "Task title"), prompt: L("这项任务要完成什么？", "What needs to be done?"), text: $draft.title, key: "title", title: true)
                    if graph == nil {
                        Button { showingConversation = true } label: {
                            TaskPropertyRow(title: L("所属会话", "Conversation")) {
                                Text(conversations.first { $0.id == conversationID }?.title
                                     ?? (!conversationID.isEmpty && !conversationsLoaded ? L("读取中…", "Loading…") : L("请选择", "Select")))
                                    .foregroundStyle(NanoTheme.accent)
                            }
                        }.buttonStyle(.plain)
                    } else if let graph {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(graph.conversation.title).font(.subheadline).foregroundStyle(NanoTheme.muted)
                            if let parentID, let parent = graph.nodes.first(where: { $0.id == parentID }) {
                                Text(L("父任务：", "Parent: ") + parent.title).font(.subheadline).foregroundStyle(NanoTheme.muted)
                            }
                        }
                    }
                    VStack(spacing: 0) {
                        Button { focusedField = nil; showingStatus = true } label: {
                            TaskPropertyRow(title: L("状态", "Status")) { TaskStatusBadge(status: draft.status) }
                        }.buttonStyle(.plain)
                        Divider()
                        Button { focusedField = nil; showingAssignee = true } label: {
                            TaskPropertyRow(title: L("负责人", "Assignee")) { TaskActorLabel(actor: draft.assignee) }
                        }.buttonStyle(.plain)
                    }.padding(.vertical, 4)
                        .overlay(alignment: .top) { Divider() }
                        .overlay(alignment: .bottom) { Divider() }

                    if showWaitingFields {
                        VStack(alignment: .leading, spacing: 14) {
                            Text(L("等待条件设置", "Waiting settings"))
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(NanoTheme.ink)
                            field(L("等待说明 · 必填", "Waiting reason · required"),
                                  prompt: L("说明当前卡点、待回复问题或跟进背景", "Describe the blocker, question, or follow-up context"),
                                  text: $draft.waitReason,
                                  key: "waitReason")
                            field(L("触发/解除条件", "Trigger / release condition"),
                                  prompt: L("例如：明天对方发来消息或外部审批通过时", "e.g. When they reach out tomorrow or approval passes"),
                                  text: $draft.waitCondition,
                                  key: "waitCondition")
                            VStack(alignment: .leading, spacing: 8) {
                                Text(L("截止时间", "Expires at")).font(.subheadline).foregroundStyle(NanoTheme.muted)
                                if let exp = draft.waitExpiresAt, !exp.isEmpty {
                                    DatePicker(
                                        L("截止时间", "Expires at"),
                                        selection: waitExpiresBinding,
                                        in: Date()...Date().addingTimeInterval(180 * 86400),
                                        displayedComponents: [.date, .hourAndMinute]
                                    )
                                        .labelsHidden()
                                    Button(L("清除截止时间", "Clear deadline"), role: .destructive) {
                                        draft.waitExpiresAt = nil
                                        draft.waitExpiresDirty = true
                                    }
                                    .font(.caption)
                                } else {
                                    Button {
                                        draft.waitExpiresAt = Self.formatWaitDate(Date().addingTimeInterval(24 * 3600))
                                        draft.waitExpiresDirty = true
                                    } label: {
                                        Label(L("设置截止时间", "Set deadline"), systemImage: "calendar.badge.plus")
                                            .font(.subheadline)
                                    }
                                }
                            }
                        }
                        .padding(14)
                        .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 12))
                    }

                    field(draft.status == "proposed" ? L("任务说明 · 必填", "Task description · required") : L("任务说明", "Task description"),
                          prompt: draft.status == "proposed" ? L("说明提议原因与批准后具体执行的动作", "State why this matters and what runs once approved") : L("补充背景要求与具体做法", "Add context and instructions"),
                          text: $draft.description,
                          key: "description")
                    if node != nil || addingResult || !draft.result.isEmpty || draft.status == "done" {
                        field(L("当前结果", "Result"), prompt: L("记录进展或交付结果", "Record progress or the outcome"), text: $draft.result, key: "result")
                    } else {
                        Button { addingResult = true; focusedField = "result" } label: {
                            Label(L("添加已有进展", "Add existing progress"), systemImage: "plus").font(.subheadline)
                        }
                    }
                    if node == nil {
                        VStack(alignment: .leading, spacing: 10) {
                            Text(L("任务结构", "Task structure")).font(.subheadline).foregroundStyle(NanoTheme.muted)
                            Picker(L("任务结构", "Task structure"), selection: $draft.mode) {
                                Text(L("单卡", "Single")).tag("none")
                                Text(L("阶段计划", "Plan")).tag("dag")
                                Text(L("探索选型", "Exploration")).tag("explore")
                            }.pickerStyle(.segmented)
                        }
                        if let graph, let parentID, graph.nodes.first(where: { $0.id == parentID })?.mode == "none" {
                            VStack(alignment: .leading, spacing: 10) {
                                Text(L("父任务的拆分方式", "How to organize the parent task")).font(.subheadline).foregroundStyle(NanoTheme.muted)
                                Picker(L("本层结构", "Parent structure"), selection: $parentMode) {
                                    Text(L("阶段计划", "Plan")).tag("dag")
                                    Text(L("探索选型", "Exploration")).tag("explore")
                                }.pickerStyle(.segmented)
                            }
                        }
                    }
                    if showingNote || reworking || !draft.changeNote.isEmpty {
                        field(reworking ? L("返工原因 · 必填", "Rework reason · required") : L("变更说明", "Change note"), prompt: L("说明这次调整的原因", "Explain this change"), text: $draft.changeNote, key: "note")
                    } else {
                        Button { showingNote = true; focusedField = "note" } label: { Label(L("添加变更说明", "Add a change note"), systemImage: "plus") }.font(.subheadline)
                    }
                }.disabled(busy || comparison != nil)
            }.padding(24)
        }.background(NanoTheme.surface).scrollDismissesKeyboard(.interactively)
            .navigationTitle(node == nil ? L("创建任务", "Create task") : L("编辑任务", "Edit task"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(L("取消", "Cancel")) { if dirty { confirmLeave = true } else { dismiss() } }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    Button { focusedField = nil; Task { await save() } } label: {
                        if busy { ProgressView() } else { Text(L("保存", "Save")).fontWeight(.semibold) }
                    }.disabled(busy || needsRefresh || cannotSave || comparison != nil || proposalIncomplete || draft.needsWaitReason(after: baseline) || draft.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || conversationID.isEmpty || (graph == nil && !conversations.contains { $0.id == conversationID }))
                }
                ToolbarItemGroup(placement: .keyboard) { Spacer(); Button(L("收起键盘", "Hide keyboard")) { focusedField = nil } }
            }
            .interactiveDismissDisabled(busy || dirty)
            .confirmationDialog(L("放弃本次修改？", "Discard changes?"), isPresented: $confirmLeave, titleVisibility: .visible) {
                Button(L("放弃修改", "Discard changes"), role: .destructive) { dismiss() }
                Button(L("继续编辑", "Keep editing"), role: .cancel) {}
            } message: { Text(L("任务尚未保存。", "Your changes have not been saved.")) }
            .sheet(isPresented: $showingStatus) { TaskStatusPicker(status: $draft.status, originalStatus: baseline?.status) }
            .sheet(isPresented: $showingAssignee) { TaskActorPicker(actors: participants, selectedKey: draft.assignee?.taskKey, context: graph?.conversation.title ?? conversations.first { $0.id == conversationID }?.title ?? "") { draft.assignee = $0 } }
            .sheet(isPresented: $showingConversation) { conversationPicker }
            .navigationDestination(isPresented: $showingComparison) {
                if let comparison {
                    TaskConflictView(conflict: comparison) { resolved in
                        draft = resolved; self.comparison = nil; showingComparison = false
                        Task { await save() }
                    }
                }
            }
            .task {
                if graph == nil { await loadChats() }
                await loadMembers()
            }
            .onChange(of: conversationID) { old, next in
                if !old.isEmpty && old != next { draft.assignee = nil }
                Task { await loadMembers() }
            }
    }

    private func field(_ label: String, prompt: String, text: Binding<String>, key: String, title: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(label).font(.subheadline).foregroundStyle(NanoTheme.muted)
            TextField(prompt, text: text, axis: .vertical).font(title ? .title2.weight(.semibold) : .body)
                .foregroundStyle(NanoTheme.ink).focused($focusedField, equals: key).accessibilityLabel(label)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
    private func loadChats(selecting id: String? = nil) async {
        do {
            let page: ItemsPage<Conversation> = try await client.get("/im/v1/conversations")
            guard !Task.isCancelled else { return }
            let writable = page.items.filter(\.isTaskWritable)
            conversations = writable
            chatError = nil
            if let id {
                guard writable.contains(where: { $0.id == id }) else {
                    chatError = L("无法写入此聊天，请重新选择。", "This conversation is not writable. Choose another.")
                    return
                }
                conversationID = id
                showingConversation = false
            } else if conversationID.isEmpty && !conversationsLoaded {
                let defaultID = writable.first(where: { $0.category == "agent" })?.id ?? writable.first?.id ?? ""
                conversationID = defaultID
                baselineConversationID = defaultID
            } else if !writable.contains(where: { $0.id == conversationID }) {
                conversationID = ""
            }
            conversationsLoaded = true
        } catch {
            conversationsLoaded = true
            chatError = error.localizedDescription
        }
    }

    private var conversationPicker: some View {
        NavigationStack {
            List {
                if let chatError {
                    ErrorNotice(message: chatError)
                    Button(L("重试", "Retry")) { Task { await loadChats() } }
                }
                Button(L("新建聊天", "New conversation"), systemImage: "square.and.pencil") { newChat = true }
                    .disabled(!conversationsLoaded)
                ForEach(conversations) { chat in
                    Button { conversationID = chat.id; showingConversation = false } label: {
                        HStack {
                            AvatarView(id: .conversation(chat, selfID: avatarDirectory.userID), size: 36)
                            Text(chat.title).foregroundStyle(NanoTheme.ink)
                            Spacer()
                            if conversationID == chat.id { Image(systemName: "checkmark") }
                        }.padding(.vertical, 6)
                    }
                }
            }.nanoList()
                .sheet(isPresented: $newChat) {
                    TaskChatCreation(client: client) { chat in
                        newChat = false
                        Task { await loadChats(selecting: chat.id) }
                    }
                }
                .navigationTitle(L("所属会话", "Conversation")).navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button(L("关闭", "Close"), systemImage: "xmark") { showingConversation = false }.labelStyle(.iconOnly) } }
        }.presentationDetents([.medium, .large]).presentationDragIndicator(.visible)
    }
    private func loadMembers() async {
        guard !conversationID.isEmpty else { participants = []; return }
        let id = conversationID
        do { let chat: Conversation = try await client.get("/im/v1/conversations/\(id.pathComponent)"); if conversationID == id { participants = chat.participants } }
        catch { self.error = error.localizedDescription }
    }
    private func reload() async {
        guard let graph else { return }
        busy = true; defer { busy = false }
        do {
            let fresh = try await client.taskGraph(graph.graph_id)
            let target = fresh.nodes.first { $0.id == (node?.id ?? parentID) }
            guard let target, fresh.conversation.can_write, target.can_edit == true else {
                cannotSave = true
                error = L("任务已被删除或不可编辑，草稿保留供复制。", "This task was deleted or is no longer editable. Your draft remains available to copy.")
                return
            }
            if let baseline, node != nil {
                comparison = TaskConflict(baseline: baseline, draft: draft, latest: target)
                self.baseline = target
                showingComparison = true
            } else { creationRefreshed = true }
            self.graph = fresh; needsRefresh = false; cannotSave = false; error = nil
            requestKey = UUID().uuidString; submittedBody = nil
        } catch { self.error = error.localizedDescription }
    }
    private func save() async {
        guard !busy, !needsRefresh, !cannotSave, comparison == nil else { return }
        if draft.needsReworkReason(after: baseline) {
            error = L("从完成恢复进行中，请填写返工原因。", "Provide a rework reason before reopening completed work.")
            showingNote = true; focusedField = "note"; return
        }
        if draft.needsWaitReason(after: baseline) {
            error = L("等待中状态需要填写等待说明。", "Waiting status requires a waiting reason.")
            focusedField = "waitReason"; return
        }
        busy = true; error = nil
        var body: [String: JSONValue]
        let path: String
        if let graph {
            var operations = draft.operations(node: baseline, parentID: parentID)
            if node == nil, let parentID, graph.nodes.first(where: { $0.id == parentID })?.mode == "none" {
                operations.insert(.object(["op": .string("update_task"), "node_id": .string(parentID), "patch": .object(["mode": .string(parentMode)])]), at: 0)
            }
            body = ["base_revision": .number(Double(graph.revision)), "operations": .array(operations), "change_note": .string(draft.changeNote)]
            if let actionConversationID, !actionConversationID.isEmpty {
                body["conversation_id"] = .string(actionConversationID)
            }
            path = "/im/v1/task-graphs/\(graph.graph_id.pathComponent)/apply"
        } else {
            var createBody: [String: JSONValue] = [
                "conversation_id": .string(conversationID),
                "title": .string(draft.title),
                "description": .string(draft.description),
                "mode": .string(draft.mode),
                "status": .string(draft.status),
                "result": .string(draft.result),
                "assignee": draft.assignee?.taskValue ?? .null
            ]
            if let uid = draft.proposed_for_user_id, !uid.isEmpty {
                createBody["proposed_for_user_id"] = .string(uid)
            }
            body = createBody
            path = "/im/v1/task-graphs"
        }
        // Preserve the key for an uncertain identical submission; edited drafts are new requests.
        if let submittedBody, submittedBody != body { requestKey = UUID().uuidString }
        submittedBody = body; body["request_key"] = .string(requestKey)
        do {
            let receipt: JSONValue = try await client.send(path, body: body)
            if let id = graph?.graph_id ?? receipt["graph_id"].stringValue {
                // Best-effort prefetch; do not turn a succeeded POST/PATCH into an error if the follow-up GET fails transiently.
                _ = try? await client.taskGraph(id)
                client.notifyTaskGraphChanged(id)
            }
            busy = false; completed()
        } catch {
            self.error = error.localizedDescription
            if graph == nil, [403, 404].contains((error as? APIError)?.status ?? 0) { await loadChats() }
            needsRefresh = (error as? APIError)?.code == "version_conflict" || (error as? APIError)?.status == 409
            busy = false
            if needsRefresh { await reload() }
        }
    }
}
