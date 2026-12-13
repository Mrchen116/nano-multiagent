import Foundation

extension Notification.Name {
    static let nanoTaskAccessReset = Notification.Name("NanoIM.TaskGraph.AccessReset")
    static let nanoTaskGraphChanged = Notification.Name("NanoIM.TaskGraph.Changed")
}

/// Lightweight message-level reference to an authoritative task-graph node.
struct TaskCardRef: Codable, Sendable, Hashable, Identifiable {
    var graph_id: String
    var node_id: String
    var id: String { cardKey }
    var cardKey: String { "\(graph_id):\(node_id)" }
}

/// Persisted waiting facts; timer and prospective cue fields combine orthogonally.
struct TaskWait: Codable, Sendable, Hashable {
    var reason: String
    var schedule_id: String? = nil
    var owner_agent_id: String? = nil
    var session_id: String? = nil
    var next_check_at: String? = nil
    var asked_user_id: String? = nil
    var kind: String? = nil
    var condition: String? = nil
    var expires_at: String? = nil
    var source_message_ids: [String]? = nil

    var effectiveKind: TaskWaitKindContract? {
        if let kind, let known = TaskWaitKindContract(rawValue: kind) { return known }
        if let asked = asked_user_id, !asked.isEmpty { return .humanReply }
        if schedule_id != nil || (next_check_at?.isEmpty == false) { return .scheduled }
        return nil
    }
}

struct TaskWaitHealth: Codable, Sendable, Hashable {
    var state: String
    var checked_at: String
    var reason_code: String? = nil
}

struct TaskNode: Codable, Identifiable, Sendable, Hashable {
    var id: String
    var container_id: String?
    var title: String
    var description: String
    var mode: String
    var status: String
    var result: String
    var change_note: String?
    var derived_from_id: String?
    var selected_candidate_id: String?
    var selection_reason: String
    var links: [String]
    var order: Int
    var created_at: String
    var updated_at: String
    var updated_by: String
    var last_chat_id: String?
    var last_chat_title: String?
    var created_by: ActorRef?
    var assignee: ActorRef?
    var updated_by_actor: ActorRef?
    var can_edit: Bool?
    var can_delete: Bool?
    var can_claim: Bool?
    var direct_counts: TaskCounts?
    var proposed_for_user_id: String? = nil
    var wait: TaskWait? = nil
    var wait_asked_user: ActorRef? = nil
    var wait_health: TaskWaitHealth? = nil
    var prereq_blocked: Bool? = nil
    var blocked_by_dag: Bool? = nil
    var root_goal_summary: String? = nil

    func isPrereqBlocked(in graph: TaskGraph? = nil) -> Bool {
        if let prereq_blocked { return prereq_blocked }
        if let blocked_by_dag { return blocked_by_dag }
        return graph?.isPrereqBlocked(id) ?? false
    }
}

struct TaskDependency: Codable, Sendable, Hashable {
    let from: String
    let to: String
}

struct TaskGraph: Codable, Sendable {
    var schema_version: Int
    var graph_id: String
    var thread_root_id: String? = nil
    var root_node_id: String
    var revision: Int
    var nodes: [TaskNode]
    var dependencies: [TaskDependency]
    var created_at: String
    var updated_at: String
    var updated_by: String
    var relative_url: String
    var conversation: TaskConversation

    var rootNode: TaskNode? {
        nodes.first { $0.id == root_node_id }
    }

    func isPrereqBlocked(_ nodeID: String) -> Bool {
        guard let node = nodes.first(where: { $0.id == nodeID }),
              let parentID = node.container_id,
              let parent = nodes.first(where: { $0.id == parentID }),
              parent.mode == "dag" else { return false }
        return dependencies.contains { edge in
            edge.to == nodeID && nodes.first(where: { $0.id == edge.from })?.status != "done"
        }
    }

    func directChildren(of scopeID: String) -> [TaskNode] {
        nodes.filter { $0.container_id == scopeID }
            .sorted { ($0.order, $0.id) < ($1.order, $1.id) }
    }

    /// Groups direct children of a scope into dependency-ordered vertical stages.
    func stageLayers(scopeID: String) -> [[TaskNode]] {
        let children = directChildren(of: scopeID)
        guard !children.isEmpty else { return [] }
        let scopeMode = nodes.first { $0.id == scopeID }?.mode ?? "none"
        if scopeMode != "dag" {
            return children.map { [$0] }
        }
        let ids = Set(children.map(\.id))
        let localEdges = dependencies.filter { ids.contains($0.from) && ids.contains($0.to) }
        if localEdges.isEmpty {
            return children.map { [$0] }
        }
        var indegree = Dictionary(uniqueKeysWithValues: children.map { ($0.id, 0) })
        var ranks = indegree
        for edge in localEdges { indegree[edge.to, default: 0] += 1 }
        var queue = children.filter { indegree[$0.id] == 0 }.map(\.id)
        while !queue.isEmpty {
            let current = queue.removeFirst()
            for edge in localEdges where edge.from == current {
                ranks[edge.to] = max(ranks[edge.to] ?? 0, (ranks[current] ?? 0) + 1)
                indegree[edge.to, default: 0] -= 1
                if indegree[edge.to] == 0 { queue.append(edge.to) }
            }
        }
        let grouped = Dictionary(grouping: children) { ranks[$0.id] ?? 0 }
        return grouped.keys.sorted().compactMap { grouped[$0] }
    }
}

struct TaskGoalProgress: Codable, Sendable, Hashable {
    var done: Int
    var total: Int
}

struct TaskGoalStage: Codable, Sendable, Hashable, Identifiable {
    var id: String
    var title: String
    var status: String
    var mode: String
    var child_count: Int? = nil
}

private enum LegacyTaskKey: String, CodingKey {
    case blocked_by_dag
}

struct TaskSummary: Codable, Identifiable, Sendable, Hashable {
    var graph_id: String
    var thread_root_id: String? = nil
    var root_node_id: String
    var revision: Int
    var updated_at: String
    var updated_by: String
    var relative_url: String
    var title: String
    var description: String? = nil
    var result: String? = nil
    var mode: String
    var status: String
    var node_id: String? = nil
    var scope_id: String? = nil
    var root_title: String? = nil
    var root_goal_summary: String? = nil
    var parent_path: [TaskPathPart]? = nil
    var conversation: TaskConversation
    var created_by: ActorRef? = nil
    var assignee: ActorRef? = nil
    var direct_counts: TaskCounts? = nil
    var proposed_for_user_id: String? = nil
    var wait: TaskWait? = nil
    var wait_asked_user: ActorRef? = nil
    var wait_health: TaskWaitHealth? = nil
    var prereq_blocked: Bool? = nil
    var can_edit: Bool? = nil
    var can_delete: Bool? = nil
    var can_claim: Bool? = nil
    var progress: TaskGoalProgress? = nil
    var stage_nodes: [TaskGoalStage]? = nil

    var id: String { graph_id + ":" + effectiveNodeID }
    var effectiveNodeID: String { node_id ?? root_node_id }
    var isPrereqBlocked: Bool { prereq_blocked ?? false }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        graph_id = try c.decode(String.self, forKey: .graph_id)
        thread_root_id = try c.decodeIfPresent(String.self, forKey: .thread_root_id)
        root_node_id = try c.decode(String.self, forKey: .root_node_id)
        revision = try c.decodeIfPresent(Int.self, forKey: .revision) ?? 1
        updated_at = try c.decodeIfPresent(String.self, forKey: .updated_at) ?? ""
        updated_by = try c.decodeIfPresent(String.self, forKey: .updated_by) ?? ""
        let gid = graph_id
        relative_url = try c.decodeIfPresent(String.self, forKey: .relative_url) ?? "/tasks/\(gid)"
        title = try c.decode(String.self, forKey: .title)
        description = try c.decodeIfPresent(String.self, forKey: .description)
        result = try c.decodeIfPresent(String.self, forKey: .result)
        mode = try c.decodeIfPresent(String.self, forKey: .mode) ?? "none"
        status = try c.decodeIfPresent(String.self, forKey: .status) ?? "todo"
        node_id = try c.decodeIfPresent(String.self, forKey: .node_id)
        scope_id = try c.decodeIfPresent(String.self, forKey: .scope_id)
        root_title = try c.decodeIfPresent(String.self, forKey: .root_title)
        root_goal_summary = try c.decodeIfPresent(String.self, forKey: .root_goal_summary)
        parent_path = try c.decodeIfPresent([TaskPathPart].self, forKey: .parent_path)
        conversation = try c.decode(TaskConversation.self, forKey: .conversation)
        created_by = try c.decodeIfPresent(ActorRef.self, forKey: .created_by)
        assignee = try c.decodeIfPresent(ActorRef.self, forKey: .assignee)
        direct_counts = try c.decodeIfPresent(TaskCounts.self, forKey: .direct_counts)
        proposed_for_user_id = try c.decodeIfPresent(String.self, forKey: .proposed_for_user_id)
        wait = try c.decodeIfPresent(TaskWait.self, forKey: .wait)
        wait_asked_user = try c.decodeIfPresent(ActorRef.self, forKey: .wait_asked_user)
        wait_health = try c.decodeIfPresent(TaskWaitHealth.self, forKey: .wait_health)
        prereq_blocked = try c.decodeIfPresent(Bool.self, forKey: .prereq_blocked)
            ?? decoder.container(keyedBy: LegacyTaskKey.self).decodeIfPresent(Bool.self, forKey: .blocked_by_dag)
        can_edit = try c.decodeIfPresent(Bool.self, forKey: .can_edit)
        can_delete = try c.decodeIfPresent(Bool.self, forKey: .can_delete)
        can_claim = try c.decodeIfPresent(Bool.self, forKey: .can_claim)
        progress = try c.decodeIfPresent(TaskGoalProgress.self, forKey: .progress)
        stage_nodes = try c.decodeIfPresent([TaskGoalStage].self, forKey: .stage_nodes)
    }
}

/// Live node summary returned by `GET /im/v1/task-graphs/nodes` and cached locally for chat task cards.
struct TaskCardNodeSummary: Codable, Identifiable, Sendable, Hashable {
    var graph_id: String
    var thread_root_id: String? = nil
    var node_id: String
    var root_node_id: String
    var revision: Int
    var scope_id: String? = nil
    var title: String
    var description: String? = nil
    var result: String? = nil
    var mode: String
    var status: String
    var proposed_for_user_id: String? = nil
    var wait: TaskWait? = nil
    var wait_asked_user: ActorRef? = nil
    var wait_health: TaskWaitHealth? = nil
    var prereq_blocked: Bool? = nil
    var root_title: String? = nil
    var root_goal_summary: String? = nil
    var parent_path: [TaskPathPart]? = nil
    var conversation: TaskConversation? = nil
    var assignee: ActorRef? = nil
    var created_by: ActorRef? = nil
    var direct_counts: TaskCounts? = nil
    var can_edit: Bool? = nil
    var relative_url: String? = nil
    var updated_at: String? = nil

    var id: String { cardKey }
    var cardKey: String { "\(graph_id):\(node_id)" }
    var isPrereqBlocked: Bool { prereq_blocked ?? false }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let gid = try c.decode(String.self, forKey: .graph_id)
        let nid = try c.decode(String.self, forKey: .node_id)
        graph_id = gid
        thread_root_id = try c.decodeIfPresent(String.self, forKey: .thread_root_id)
        node_id = nid
        root_node_id = try c.decodeIfPresent(String.self, forKey: .root_node_id) ?? nid
        revision = try c.decodeIfPresent(Int.self, forKey: .revision) ?? 1
        scope_id = try c.decodeIfPresent(String.self, forKey: .scope_id)
        title = try c.decode(String.self, forKey: .title)
        description = try c.decodeIfPresent(String.self, forKey: .description)
        result = try c.decodeIfPresent(String.self, forKey: .result)
        mode = try c.decodeIfPresent(String.self, forKey: .mode) ?? "none"
        status = try c.decodeIfPresent(String.self, forKey: .status) ?? "todo"
        proposed_for_user_id = try c.decodeIfPresent(String.self, forKey: .proposed_for_user_id)
        wait = try c.decodeIfPresent(TaskWait.self, forKey: .wait)
        wait_asked_user = try c.decodeIfPresent(ActorRef.self, forKey: .wait_asked_user)
        wait_health = try c.decodeIfPresent(TaskWaitHealth.self, forKey: .wait_health)
        prereq_blocked = try c.decodeIfPresent(Bool.self, forKey: .prereq_blocked)
            ?? decoder.container(keyedBy: LegacyTaskKey.self).decodeIfPresent(Bool.self, forKey: .blocked_by_dag)
        root_title = try c.decodeIfPresent(String.self, forKey: .root_title)
        root_goal_summary = try c.decodeIfPresent(String.self, forKey: .root_goal_summary)
        parent_path = try c.decodeIfPresent([TaskPathPart].self, forKey: .parent_path)
        conversation = try c.decodeIfPresent(TaskConversation.self, forKey: .conversation)
        assignee = try c.decodeIfPresent(ActorRef.self, forKey: .assignee)
        created_by = try c.decodeIfPresent(ActorRef.self, forKey: .created_by)
        direct_counts = try c.decodeIfPresent(TaskCounts.self, forKey: .direct_counts)
        can_edit = try c.decodeIfPresent(Bool.self, forKey: .can_edit)
        relative_url = try c.decodeIfPresent(String.self, forKey: .relative_url)
        updated_at = try c.decodeIfPresent(String.self, forKey: .updated_at)
    }
}

struct TaskFocusCounts: Codable, Sendable, Hashable {
    var needs_you: Int = 0
    var stashed: Int = 0
    var active: Int = 0
    var goals: Int = 0
    var completed: Int = 0
}

struct TaskFocusCursors: Codable, Sendable, Hashable {
    var needs_you: String? = nil
    var stashed: String? = nil
    var active: String? = nil
    var goals: String? = nil
    var completed: String? = nil
}

/// Aggregated response for `GET /im/v1/task-graphs/focus`.
struct TaskFocusResponse: Codable, Sendable {
    var needs_you: [TaskSummary]
    var stashed: [TaskSummary]
    var active: [TaskSummary]
    var goals: [TaskSummary]
    var completed: [TaskSummary]
    var completed_count: Int
    var counts: TaskFocusCounts
    var next_cursors: TaskFocusCursors

    private enum CodingKeys: String, CodingKey {
        case needs_you, stashed, active, goals, completed, completed_count, counts, next_cursors
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let needs = try c.decodeIfPresent([TaskSummary].self, forKey: .needs_you) ?? []
        let stash = try c.decodeIfPresent([TaskSummary].self, forKey: .stashed) ?? []
        let act = try c.decodeIfPresent([TaskSummary].self, forKey: .active) ?? []
        let gls = try c.decodeIfPresent([TaskSummary].self, forKey: .goals) ?? []
        let compItems = try c.decodeIfPresent([TaskSummary].self, forKey: .completed) ?? []
        let comp = try c.decodeIfPresent(Int.self, forKey: .completed_count) ?? compItems.count
        needs_you = needs
        stashed = stash
        active = act
        goals = gls
        completed = compItems
        completed_count = comp
        counts = try c.decodeIfPresent(TaskFocusCounts.self, forKey: .counts)
            ?? TaskFocusCounts(needs_you: needs.count, stashed: stash.count, active: act.count, goals: gls.count, completed: comp)
        next_cursors = try c.decodeIfPresent(TaskFocusCursors.self, forKey: .next_cursors) ?? TaskFocusCursors()
    }
}

struct TaskGraphPage: Decodable, Sendable {
    let items: [TaskSummary]
    let next_cursor: String?
    let total: Int
}

struct TaskActivity: Decodable, Identifiable, Sendable {
    let graph_id: String
    let node_id: String
    let root_node_id: String?
    let scope_id: String?
    let title: String
    let root_title: String
    let status: String
    let updated_at: String
    let mode: String?
    let description: String?
    let result: String?
    let proposed_for_user_id: String?
    let wait: TaskWait?
    let assignee: ActorRef?
    let conversation_id: String?
    let conversation: TaskConversation?
    let thread_root_id: String?
    let direct_counts: TaskCounts?
    let can_edit: Bool?
    let is_for_me: Bool?
    let is_cross_chat: Bool?
    let is_goal_graph: Bool?
    let child_count: Int?
    var id: String { graph_id + ":" + node_id }
}

/// Action-priority status order for conversation-scoped task lists (active first, inactive/terminal folded).
let conversationTaskStatusOrder: [String] = [
    "proposed", "doing", "waiting", "in_review", "todo",
    "paused", "backlog", "done", "closed"
]

let conversationTaskActiveStatuses: Set<String> = [
    "proposed", "doing", "waiting", "in_review", "todo"
]

let conversationTaskInitialCollapsed: Set<String> = [
    "paused", "backlog", "done", "closed"
]

let taskStatuses = TaskStatusContract.allCases.map(\.rawValue)

func isKnownTaskStatus(_ status: String) -> Bool {
    taskStatuses.contains(status)
}

/// Maps the nine canonical statuses to exact badge words while safely displaying unknown future statuses.
func taskStatus(_ status: String) -> String {
    guard let known = TaskStatusContract(rawValue: status) else {
        let trimmed = status.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? L("未知状态", "Unknown") : trimmed
    }
    switch known {
    case .proposed: return L("待拍板", "Proposed")
    case .todo: return L("待办", "To do")
    case .doing: return L("推进中", "Advancing")
    case .waiting: return L("等待中", "Waiting")
    case .inReview: return L("待确认", "In review")
    case .done: return L("已完成", "Done")
    case .paused: return L("已暂缓", "Paused")
    case .backlog: return L("先存着", "Backlog")
    case .closed: return L("已关闭", "Closed")
    }
}

func taskEditableStatuses(_ current: String?) -> [String] {
    var base = taskStatuses.filter { $0 != "waiting" || current == "waiting" }
    if let current, !current.isEmpty, !base.contains(current) { base.append(current) }
    return base
}

func taskGroupContains(_ group: String, status: String) -> Bool {
    group == status || (group == "todo" && status == "paused") || (group == "doing" && status == "waiting")
}

struct TaskConversation: Codable, Sendable, Hashable {
    var id: String
    var title: String
    var visibility: String
    var dissolved_at: String? = nil
    var is_member: Bool
    var can_write: Bool
}

struct TaskCounts: Codable, Sendable, Hashable {
    var proposed: Int? = nil
    var todo: Int
    var doing: Int
    var waiting: Int
    var in_review: Int
    var done: Int
    var paused: Int
    var backlog: Int? = nil
    var closed: Int
    var total: Int

    var proposedCount: Int { proposed ?? 0 }
    var backlogCount: Int { backlog ?? 0 }
    var summary: String { L("直属子任务：已完成 \(done) / 共 \(total)", "Direct subtasks: \(done) done / \(total) total") }
}

struct TaskPathPart: Codable, Sendable, Hashable {
    var id: String
    var title: String
    var mode: String? = nil
}

extension ActorRef {
    var taskKey: String { type + ":" + id }
    var taskName: String { display_name ?? id }
    var taskValue: JSONValue { .object(["type": .string(type), "id": .string(id)]) }
}

enum TaskOperations {
    /// Builds the `approve_task` mutation payload for `/im/v1/task-graphs/:id/apply`.
    static func approve(nodeID: String, assignee: ActorRef? = nil) -> JSONValue {
        var payload: [String: JSONValue] = [
            "op": .string("approve_task"),
            "node_id": .string(nodeID)
        ]
        if let assignee { payload["assignee"] = assignee.taskValue }
        return .object(payload)
    }

    static func setStatus(nodeID: String, status: String) -> JSONValue {
        .object([
            "op": .string("update_task"),
            "node_id": .string(nodeID),
            "patch": .object(["status": .string(status)])
        ])
    }

    static func setMode(nodeID: String, mode: String) -> JSONValue {
        .object([
            "op": .string("update_task"),
            "node_id": .string(nodeID),
            "patch": .object(["mode": .string(mode)])
        ])
    }
}

struct TaskDraft: Equatable {
    var title = ""
    var description = ""
    var result = ""
    var mode = "none"
    var status = "todo"
    var assignee: ActorRef?
    var proposed_for_user_id: String? = nil
    var waitReason = ""
    var waitCondition = ""
    var waitExpiresAt: String? = nil
    var waitExpiresDirty = false
    var changeNote = ""

    init(node: TaskNode? = nil, defaultMode: String = "none") {
        self.mode = defaultMode
        if let node {
            title = node.title
            description = node.description
            result = node.result
            mode = node.mode
            status = node.status
            assignee = node.assignee
            proposed_for_user_id = node.proposed_for_user_id
            waitReason = node.wait?.reason ?? ""
            waitCondition = node.wait?.condition ?? ""
            waitExpiresAt = node.wait?.expires_at
            waitExpiresDirty = false
        }
    }

    func operations(node: TaskNode?, parentID: String?) -> [JSONValue] {
        if let node {
            var patch: [String: JSONValue] = [
                "title": .string(title),
                "description": .string(description),
                "result": .string(self.result),
                "status": .string(status)
            ]
            if proposed_for_user_id != node.proposed_for_user_id {
                patch["proposed_for_user_id"] = proposed_for_user_id.map(JSONValue.string) ?? .null
            }
            if node.status == "waiting" && status == "waiting" {
                let trimmedReason = waitReason.trimmingCharacters(in: .whitespacesAndNewlines)
                let trimmedCondition = waitCondition.trimmingCharacters(in: .whitespacesAndNewlines)
                let priorReason = (node.wait?.reason ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                let priorCondition = (node.wait?.condition ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                let waitChanged = trimmedReason != priorReason || trimmedCondition != priorCondition || waitExpiresDirty
                if waitChanged {
                    var waitObj: [String: JSONValue] = [
                        "reason": .string(trimmedReason)
                    ]
                    if let kind = node.wait?.kind, !kind.isEmpty { waitObj["kind"] = .string(kind) }
                    if let asked = node.wait?.asked_user_id, !asked.isEmpty { waitObj["asked_user_id"] = .string(asked) }
                    if let sources = node.wait?.source_message_ids, !sources.isEmpty {
                        waitObj["source_message_ids"] = .array(sources.map(JSONValue.string))
                    }
                    if let sched = node.wait?.schedule_id, !sched.isEmpty { waitObj["schedule_id"] = .string(sched) }
                    if let owner = node.wait?.owner_agent_id, !owner.isEmpty { waitObj["owner_agent_id"] = .string(owner) }
                    if let sess = node.wait?.session_id, !sess.isEmpty { waitObj["session_id"] = .string(sess) }
                    if let next = node.wait?.next_check_at, !next.isEmpty { waitObj["next_check_at"] = .string(next) }
                    waitObj["condition"] = trimmedCondition.isEmpty ? .null : .string(trimmedCondition)
                    if !waitExpiresDirty {
                        if let preserved = node.wait?.expires_at, !preserved.isEmpty {
                            waitObj["expires_at"] = .string(preserved)
                        }
                    } else if let edited = waitExpiresAt, !edited.isEmpty {
                        waitObj["expires_at"] = .string(edited)
                    } else {
                        waitObj["expires_at"] = .null
                    }
                    patch["wait"] = .object(waitObj)
                }
            }
            var ops: [JSONValue] = [.object(["op": .string("update_task"), "node_id": .string(node.id), "patch": .object(patch)])]
            if assignee?.taskKey != node.assignee?.taskKey {
                ops.append(.object(["op": .string("set_assignee"), "node_id": .string(node.id), "assignee": assignee?.taskValue ?? .null]))
            }
            return ops
        }
        var add: [String: JSONValue] = [
            "op": .string("add_task"),
            "client_ref": .string("new"),
            "container_id": .string(parentID ?? ""),
            "title": .string(title),
            "description": .string(description),
            "mode": .string(mode),
            "status": .string(status),
            "result": .string(result),
            "assignee": assignee?.taskValue ?? .null
        ]
        if let userID = proposed_for_user_id, !userID.isEmpty {
            add["proposed_for_user_id"] = .string(userID)
        }
        return [.object(add)]
    }
}

enum TaskEditField: String, CaseIterable, Identifiable {
    case title, description, result, status, assignee, waitReason, waitCondition, waitExpiresAt
    var id: String { rawValue }
    var label: String {
        switch self {
        case .title: return L("任务标题", "Task title")
        case .description: return L("任务说明", "Description")
        case .result: return L("当前结果", "Result")
        case .status: return L("状态", "Status")
        case .assignee: return L("负责人", "Assignee")
        case .waitReason: return L("等待说明", "Waiting reason")
        case .waitCondition: return L("触发/解除条件", "Trigger / release condition")
        case .waitExpiresAt: return L("截止时间", "Expires at")
        }
    }
    func value(in draft: TaskDraft) -> String {
        switch self {
        case .title: return draft.title
        case .description: return draft.description
        case .result: return draft.result
        case .status: return draft.status
        case .assignee: return draft.assignee?.taskKey ?? ""
        case .waitReason: return draft.waitReason
        case .waitCondition: return draft.waitCondition
        case .waitExpiresAt: return draft.waitExpiresAt ?? ""
        }
    }
    func display(in draft: TaskDraft) -> String {
        if self == .status { return taskStatus(draft.status) }
        if self == .assignee { return draft.assignee?.taskName ?? L("未分配", "Unassigned") }
        return value(in: draft).isEmpty ? L("未填写", "Empty") : value(in: draft)
    }
    func copy(from source: TaskDraft, to target: inout TaskDraft) {
        switch self {
        case .title: target.title = source.title
        case .description: target.description = source.description
        case .result: target.result = source.result
        case .status: target.status = source.status
        case .assignee: target.assignee = source.assignee
        case .waitReason: target.waitReason = source.waitReason
        case .waitCondition: target.waitCondition = source.waitCondition
        case .waitExpiresAt:
            target.waitExpiresAt = source.waitExpiresAt
            target.waitExpiresDirty = source.waitExpiresDirty
        }
    }
}

/// Reconciles independent edits while requiring a choice for competing edits.
/// No choice writes data; the caller must still submit against the fresh revision.
struct TaskConflict {
    let mine: TaskDraft
    let latest: TaskDraft
    let fields: [TaskEditField]
    let retained: [TaskEditField]
    let adopted: [TaskEditField]
    private let merged: TaskDraft

    init(baseline: TaskNode, draft: TaskDraft, latest: TaskNode) {
        let before = TaskDraft(node: baseline), remote = TaskDraft(node: latest)
        var merged = draft
        var fields: [TaskEditField] = [], retained: [TaskEditField] = [], adopted: [TaskEditField] = []
        for field in TaskEditField.allCases {
            let localChanged = field.value(in: draft) != field.value(in: before)
            let remoteChanged = field.value(in: remote) != field.value(in: before)
            if !localChanged {
                field.copy(from: remote, to: &merged)
                if remoteChanged { adopted.append(field) }
            } else if remoteChanged && field.value(in: draft) != field.value(in: remote) {
                fields.append(field)
            } else { retained.append(field) }
        }
        self.mine = draft; self.latest = remote; self.merged = merged
        self.fields = fields; self.retained = retained; self.adopted = adopted
    }

    func resolved(keepingMine choices: [TaskEditField: Bool]) -> TaskDraft? {
        guard fields.allSatisfy({ choices[$0] != nil }) else { return nil }
        var result = merged
        for field in fields { field.copy(from: choices[field] == true ? mine : latest, to: &result) }
        return result
    }
}

extension TaskDraft {
    func needsReworkReason(after node: TaskNode?) -> Bool {
        node?.status == "done" && status == "doing" && changeNote.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    func needsWaitReason(after node: TaskNode?) -> Bool {
        node?.status == "waiting" && status == "waiting" && waitReason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
}

extension IMClient {
    func taskGraph(_ id: String) async throws -> TaskGraph {
        let graph: TaskGraph = try await get("/im/v1/task-graphs/\(id.pathComponent)", query: IMQuery.tasksGet(view: "all"))
        guard graph.schema_version == 2 else { throw APIError(status: 422, detail: L("暂不支持此任务图版本。", "Unsupported task graph version.")) }
        return graph
    }

    func taskFocus(scope: String = "mine", query: String = "", assignee: ActorRef? = nil,
                   conversationID: String? = nil, section: String? = nil, cursor: String? = nil,
                   limit: Int = 30) async throws -> TaskFocusResponse {
        let assigneeFilter = scope == "assignee" ? assignee : nil
        let params = IMQuery.tasksFocus(assignee_type: assigneeFilter?.type, assignee_id: assigneeFilter?.id,
            conversation_id: conversationID == "" ? nil : conversationID, query: query.isEmpty ? nil : query,
            limit: String(limit), cursor: cursor, scope: scope, section: section)
        return try await get("/im/v1/task-graphs/focus", query: params)
    }

    func taskNodes(_ refs: [TaskCardRef]) async throws -> [TaskCardNodeSummary] {
        guard !refs.isEmpty else { return [] }
        struct Response: Decodable, Sendable, IMHTTPReply {
            static let imReplies: Set<IMNativeOperation> = [.tasksNodes]
            let items: [TaskCardNodeSummary]
        }
        let joined = refs.prefix(50).map(\.cardKey).joined(separator: ",")
        let response: Response = try await get("/im/v1/task-graphs/nodes", query: IMQuery.tasksNodes(refs: joined))
        return response.items
    }

    func applyTask(_ graph: TaskGraph, operations: [JSONValue], note: String = "", conversationID: String? = nil, key: String) async throws {
        try await applyTaskOperations(graphID: graph.graph_id, revision: graph.revision, operations: operations, note: note, conversationID: conversationID, key: key)
    }

    func applyTaskOperations(graphID: String, revision: Int, operations: [JSONValue], note: String = "", conversationID: String? = nil, key: String = UUID().uuidString) async throws {
        var body: [String: JSONValue] = [
            "base_revision": .number(Double(revision)),
            "request_key": .string(key),
            "operations": .array(operations),
            "change_note": .string(note)
        ]
        if let conversationID, !conversationID.isEmpty {
            body["conversation_id"] = .string(conversationID)
        }
        do {
            let _: JSONValue = try await send("/im/v1/task-graphs/\(graphID.pathComponent)/apply", body: body)
        } catch let apiError as APIError where apiError.status == 409 || apiError.code == "version_conflict" {
            let fresh = try await taskGraph(graphID)
            var retryBody: [String: JSONValue] = [
                "base_revision": .number(Double(fresh.revision)),
                "request_key": .string(UUID().uuidString),
                "operations": .array(operations),
                "change_note": .string(note)
            ]
            if let conversationID, !conversationID.isEmpty {
                retryBody["conversation_id"] = .string(conversationID)
            }
            let _: JSONValue = try await send("/im/v1/task-graphs/\(graphID.pathComponent)/apply", body: retryBody)
        }
        notifyTaskGraphChanged(graphID)
    }

    func approveTask(graphID: String, revision: Int, nodeID: String, assignee: ActorRef? = nil, note: String = "", conversationID: String? = nil, key: String = UUID().uuidString) async throws {
        try await applyTaskOperations(graphID: graphID, revision: revision, operations: [TaskOperations.approve(nodeID: nodeID, assignee: assignee)], note: note, conversationID: conversationID, key: key)
    }

    func createQuickTask(conversationID: String, title: String, key: String = UUID().uuidString) async throws {
        let body: [String: JSONValue] = [
            "conversation_id": .string(conversationID),
            "title": .string(title),
            "mode": .string("none"),
            "status": .string("todo"),
            "request_key": .string(key)
        ]
        let receipt: JSONValue = try await send("/im/v1/task-graphs", body: body)
        notifyTaskGraphChanged(receipt["graph_id"].stringValue ?? "")
    }

    nonisolated func notifyTaskGraphChanged(_ graphID: String) {
        Task { @MainActor in
            NotificationCenter.default.post(name: .nanoTaskGraphChanged, object: self, userInfo: ["graph_id": graphID])
        }
    }
}
