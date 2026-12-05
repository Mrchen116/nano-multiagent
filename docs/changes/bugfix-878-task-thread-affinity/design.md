# bugfix-878: Task Graph 轻量关联 Thread 与防跳回主对话 — 技术方案

> 对齐: [incident.md](incident.md)

## Changelog

## 现状分析

### 涉及范围

- **共享契约（`packages/product-contracts`）**：`src/im-task-http.ts`（HTTP/RPC 任务图请求与响应结构）、`src/task-execution.ts`（`TaskResponsibility` 执行快照类型）、`src/runtime-control-rpc.ts`（`product.task_execution.snapshot` RPC schema）、`src/index.ts`（`RelayInput['message']` 可选 `thread_root_message_id`）；同步生成的 `src/IM/ios/NanoIM/Client/GeneratedContracts.swift` 与 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`（由 `scripts/generate-client-contracts.ts` 生成）。
- **IM 中心服务（`apps/im-server`）**：`src/task-graphs.ts`（任务图建卡、预览校验 `prepareWaits`、文档校验、统一存活 Thread 过滤、摘要/列表/焦点台/详情/feedback 投影、通知持久化）、`src/messaging.ts`（`persistTaskNotice`、`enqueueRelays`、`syncTaskContext`）、`src/threads.ts`（复用顶层 Thread 根消息校验语义）、`src/personal-actions.ts`（核对 PA 共享群建卡 `pa.action.prepare` → `executeDelegated` 透传 `thread_root_id`）。
- **PA 网关与工具路由（`packages/personal-assistant`）**：`src/global-agent.ts`（`task_graph` 工具入参用 `splitResolvedTarget` 拆解 `<chat_id>:<root_id>`）、`src/tool-references.ts`（短引用编解码与 `thread_root_id` / `delivery_target` 投影）、`src/inbox.ts`（`task-context` 系统消息投影与文案）、`src/task-execution.ts`（`TaskExecution.snapshot` 透出统一短引用的 `conversation_id` / `thread_root_id` / `delivery_target`）、随包内置 Skills `assets/skills/nano-ongoing-work/SKILL.md` 与 `assets/skills/nano-proactive-care/SKILL.md`。
- **DSH 集成与提示词（`packages/dsh-integration`）**：`src/global-mode.ts`（`Threads` 工具列表与公开发布投递规则）、`src/features/task-graphs.ts`（Feature 引导与 `task-feedback` 延迟上下文注入，含内部子 Agent 分支）、`src/features/task-graph-schema.ts`（`target` 参数描述）、`src/task-execution.ts`（`doing` 唤醒与定时复查载荷映射及 Global/SingleThread 投递指引）。
- **前端与原生客户端（`src/IM/frontend`、`src/IM/ios`）**：
  - Web/Desktop：`src/IM/frontend/src/features/tasks/task-focus-desk.tsx`（`waiting`「回聊天回复」）、`task-detail-drawer.tsx`（顶部/底部回聊链接）、`task-graphs-page.tsx`（全景顶栏所属会话链接与 `discuss` 引用回聊）。
  - iOS：`src/IM/ios/NanoIM/Features/Tasks/TaskModels.swift`（`TaskGraph`、`TaskSummary`、`TaskCardNodeSummary` 解码 `thread_root_id`）、`TaskGraphView.swift`、`TasksView.swift`、`src/IM/ios/NanoIM/Features/Chat/TaskEmbeddedCardsView.swift`、`ChatStore.swift`、`ThreadView.swift`、`src/IM/ios/NanoIM/App/NanoIMApp.swift`。

### 既有约束

- **跨包依赖边界（`SPEC.md` / `AGENTS.md`）**：PA 可依赖 `channels` 与 `product-contracts`；IM 仅依赖 `product-contracts`；`dsh-integration` 仅通过公开 DSH exports 接入；不跨包相对路径绕过。
- **固定会话访问边界（`docs/specs/im/task-graphs.md`、`docs/specs/gateway/task-graphs.md`）**：`conversation_id` 是权限、空间隔离、成员写权限、「本群任务」与 SingleThread 作用域的唯一锚点，绝不因关联 Thread 而改变任务访问范围或分裂权限。
- **8 字符短引用约束（`packages/personal-assistant/src/tool-references.ts`）**：Agent 工具侧暴露的所有原子 ID 保持 `<= 8` 字符短引用，复合目标继续沿用 `<short_chat>:<short_root>` 语法，同一载荷内 `conversation_id` 与 `delivery_target` 前缀必须一致。
- **客户端契约同步（`scripts/generate-client-contracts.ts`）**：修改 `im-task-http.ts` 后须同步运行契约生成器并保持 `pnpm run check:client-contracts` 通过。

### 可复用能力

- **`splitResolvedTarget` / `joinThreadTarget` / `ToolReferences`（`packages/personal-assistant/src/tool-references.ts`）**：**直接复用**。`global-agent.ts` 的 `inbox` / `read_messages` / `search_messages` / `send_message` 均使用 `store.toolReferences.splitResolvedTarget(binding.agentId, ...)` 拆分已还原的内部与外部复合目标；`task_graph` 边界复用同一方法。
- **`messages.thread_root_id` 与 `recordThreadDelivery`（`apps/im-server/src/message-records.ts`、`src/threads.ts`）**：**直接复用**。`message-records.ts:417-460` 对带 `thread_root_id` 的内部消息已自动跳过主时间线 `last_message_preview` 与主时间线 `unread_count` 累加；`threads.ts:27` 对 `sender_type === 'system'` 自动跳过 `thread_follows` 强关注与未读红点轰炸；`records.event()` 自动在 `message.created` 中带出 `thread_root_message_id`；`threadSummary`（`message-records.ts:285-315`）保留非 `thread_unfollowed` 计数，使夜间基于尚无回复的主时间线消息开卡时，原消息自然显现该 Thread 入口便于用户从主时间线发现，符合预期。
- **Web 与 iOS 既有 Thread 深链路由**：**直接复用**。Web 已有 `/chat/:id?thread=:root` 与 `threadDraftKey(conversationId, rootId)`（`thread-column.tsx:115`）；iOS 已有 `chat.pendingThreadTarget = .init(conversationID: id, rootMessageID: rootID)`（`NanoIMApp.swift:487`）与 `resolvePendingThreadRoot`（`ChatStore.swift:654-666`）。

### 相关历史

- `feat-849-thread-unread-navigation`：在私聊与群聊落地了统一的 `<chat_id>:<root_id>` Thread 语义与前端/iOS 深链路由，但未同步扩展 `task_graph`。
- `feat-805` / `feat-785`：确立了单卡根 `mode: "none"`、聚焦台与 `task-feedback` 固定所属会话交付规则，是本次提示词冲突的来源基线。

## 架构总览

```mermaid
flowchart LR
  Agent["Global / PA / SingleThread Agent"] -->|"target: c_xxx or c_xxx:root_id"| PA["PA Gateway (global-agent.ts + tool-references.ts)"]
  PA -->|"conversation_id + optional thread_root_id"| IM["IM Server (task-graphs.ts + messaging.ts)"]
  IM -->|"document_json.thread_root_id (nullable)"| DB[("task_graphs + messages")]
  IM -->|"liveThreadRoot(doc) -> system notice & all read/feedback projections"| DB
  IM -->|"summary/get/list/focus/feedback/snapshot + conversation_id + live thread_root_id"| PA
  PA -->|"consistent short conversation_id + delivery_target"| DSH["dsh-integration Prompts & Context"]
  DSH --> Agent
  IM -->|"live thread_root_id in taskHttp"| Clients["Web / Desktop / iOS Back-to-Chat"]
```

- **Before**：`task_graph` 丢弃/拒绝 `:root_id`，`document_json` 无 Thread 字段，`summary(doc)` 无 `conversation_id`，系统通知恒发主时间线，`task-feedback`/`task-execution`/`task-context`/`global-mode` 只暴露顶层 `conversation_id` 并强压模型发回主会话，Web/iOS 回聊只打开主时间线。
- **After**：权限与列表归属仍 100% 锁定纯 `conversation_id`；`document_json` 增加可选 `thread_root_id`；IM 统一通过 `liveThreadRoot(doc)` 在写通知与全部读/回包/反馈/执行快照层过滤已失效根消息并退回 `null`；PA 边界使用 `splitResolvedTarget` 双向映射 `target` ↔ `{conversation_id, thread_root_id}` 并提供前缀一致的短引用 `conversation_id` 与 `delivery_target`；上下文提示与内置 Skill 区分“不跨聊天串台”与“同聊天内默认回关联 Thread、顺应用户当前发言位置”；Web/iOS 所有回聊与引用入口优先定位关联 Thread 并在极端本地缓存失效时退回主对话草稿。

## 关键决策

### D1. 底层正交存储 `conversation_id` + 可选 `document_json.thread_root_id`，不把 `conversation_id` 改成复合字符串

**结论**：`task_graphs.conversation_id` 保持纯 `conversations.id`；可选软关联 `thread_root_id: string | null` 存于 `document_json`（保持 `schema_version: 2`），不在 SQLite 新增列或破坏性迁移。

- **理由**：`conversation_id` 是外键（`task_node_chat_activity`、`task_context_index`）、成员鉴权（`conversationAccess`）、本群任务聚合和 SingleThread 绑定的唯一锚点；按已对齐体验，Thread 不作为独立权限或列表筛选条件，也无按 `thread_root_id` 做 SQL 过滤的诉求。放进 `document_json` 与旧图天然零迁移兼容（缺省视为 `null`），并被全部读写与通知路径自动读取。
- **拒绝备选**：将 `conversation_id` 扩展为 `c_xxx:root_id` 会破坏全部外键与鉴权查询，且把“权限归属”和“讨论落点”两个正交概念耦合。
- **风险**：无索引按 `thread_root_id` 反查任务图；当前所有查询均先按权限范围与 `conversation_id` 读图，不存在性能瓶颈。

### D2. 创建时严格校验显式 `thread_root_id`，读/回包/通知全路径统一按 `liveThreadRoot` 宽容退化

**结论**：`action="create"` 显式传入 `thread_root_id`（由 `target="<chat>:<root>"` 在网关拆出，或 HTTP/PA 委托调用直接传入）时，校验目标会话为非外部会话且该消息为同会话下存在的合法顶层消息（`thread_root_id IS NULL`、`sender_type IN ('user','agent')`、`delivery_status IN ('completed','sent','pending')`，与 `threadRootOrFail` 一致），无效时返回清晰 `TaskGraphError('invalid_arguments', ...)`；`prepareWaits` 预览草稿同步写入 `thread_root_id: args.thread_root_id ?? null`，确保带 `wait.schedule_id` 创建时预览校验与正式事务一致。在**所有后续读/回包/反馈/执行快照与写通知路径**（`summary`、`get`（含 `view="all"` 与 `view="scope"`）、`projectNodeCard`、`list`、`focus`、`batchNodes`、`apply` `feedback`、`executionSnapshot`、`persistNotices`、`pauseExecution`、`freezeAgent`），统一通过 `liveThreadRoot(doc)` 动态校验根消息存活，失效时返回 `null`（写通知退回主时间线、客户端回聊退回主时间线、Agent `delivery_target` 退回纯会话引用），避免 404 或草稿丢失。

- **理由**：仅在写通知时检查存活不够——若读路径和回包仍吐出已失效 `thread_root_id`，Web `ThreadColumn` 遇 404 会锁死输入区、iOS 跳转失败会丢引用草稿、Agent `send_message` 会遇 404 失败。统一在 IM 权威层收口 `liveThreadRoot`，所有消费者自然获得一致的平滑退化。
- **拒绝备选**：在 `apply`/`delete` 传入 `target="<chat>:<root>"` 时自动改写原图的 `thread_root_id`——容易因一次顺手更新意外漂移默认落点；`global-agent.ts` 在 `apply`/`delete` 上仍允许传入 `<chat>:<root>` 并通过 `splitResolvedTarget` 安全拆出 `conversation_id` 作为讨论来源，绝不附加 `thread_root_id`。
- **额外边界**：
  1. `messaging.ts::enqueueRelays` 对群聊内带 `thread_root_id` 的消息原本受 `threadAddressesAgent`（需已关注该 Thread）过滤，且 L953 无条件置 `addressed_to_agent: true`。对 `sender_type === 'system' && system_notice?.kind === 'task_graph'`，若 Agent 属于 `system_notice.attention_actor_ids` 且具备会话访问权，跳过 `threadAddressesAgent` 过滤以保证实时推送不漏；同时 L953 排除 `task_graph` 系统消息，不错误附加 `addressed_to_agent: true`。
  2. `personal-actions.ts` 承载 PA 共享群建卡审核（`pa.action.prepare` → `executeDelegated`）：`command.arguments.thread_root_id` 原样进入 payload 摘要并由 `TaskGraphService.executeDelegated` 复用同一创建校验，无需单独分叉。

### D3. Agent 工具表面统一仅用复合 `target`，全链路提供前缀一致的短引用 `conversation_id` + `delivery_target`

**结论**：`task_graph` 工具定义保持 `additionalProperties: false`，不新增独立 `thread_root_id` 工具参数，**统一仅通过 `target` 表达 `<chat_id>` 或 `<chat_id>:<root_id>`**（`single_thread` 额外支持 `current:<root_id>`；`global` 模式传入字面量 `current` / `current:<root_id>` 时拒绝为 `conversation_required`，绝不把字面量 `current` 透传给 `imConversation`）。PA 网关在 `global-agent.ts` 复用 `store.toolReferences.splitResolvedTarget(binding.agentId, rawTarget)`（兼容经 `references.arguments()` 还原后的 `external:...:root`）。IM `summary(doc)` 补齐 `conversation_id` 与存活 `thread_root_id`，使 `create`/`apply`/`get`/`list`/`focus`/`feedback`/`task-context`/`task-execution` 全部在模型侧呈现前缀严格一致的短引用 `conversation_id` 与 `delivery_target`。`SingleThread` 任务唤醒明确指引：当 `delivery_target` 包含 Thread 时使用 `send_message(target=delivery_target)` 投递并以 `NO_REPLY` 收尾。

- **理由**：与 `inbox`、`send_message`、`read_messages`、`threads` 寻址语法单一且一致；避免 `splitThreadTarget` 在外部会话上短路、避免 `create`/`apply` 缺 `conversation_id` 导致无 `delivery_target`、避免 `task-execution` 混用原始长 `conversation.id` 与 8 字符短 `delivery_target`，并解决 `SingleThread` 唤醒默认落回主时间线的问题。
- **拒绝备选**：同时在 `task_graph` 工具里开放 `target` 和 `thread_root_id` 两个入口——会制造参数歧义与额外短引用解码面。

### D4. Web / Desktop / iOS 全量回聊与引用入口统一按 `targetChatId === graph.conversation.id && thread_root_id` 定位 Thread

**结论**：覆盖 Web 全部回聊/引用入口（`task-focus-desk.tsx` 的 `waiting`「回聊天回复」、`task-detail-drawer.tsx` 的顶部/底部回聊链接、`task-graphs-page.tsx` 的全景顶栏所属会话链接与 `discuss` 引用回聊）及 iOS 全部入口（`TaskGraphView.swift`、`TasksView.swift`、`TaskEmbeddedCardsView.swift`、`NanoIMApp.swift`），仅当目标聊天等于任务所属会话且 `thread_root_id` 非空时打开对应 Thread 并把引用追加到该 Thread 草稿；跨群协作（`last_chat_id !== graph.conversation.id`）保持进入最后编辑群主聊天，绝不错误拼接源群 `thread_root_id`。iOS 在 `ChatStore` 中新增轻量 `threadDrafts: [String: String]`（键 `"\(conversationID):\(rootMessageID)"`）与 `PendingThreadTarget.fallbackDraft`，由 `ThreadView` 双向同步并在发送后清空；若本地缓存任务指向已失效 Thread 且 `resolvePendingThreadRoot` 返回 `nil`，将 `fallbackDraft` 自动回退追加至主对话草稿，保证零草稿丢失。

- **理由**：补齐焦点台 `waiting`「回聊天回复」与聊天活卡片详情回聊这两个高频入口，避免不同入口行为割裂及 iOS 签名编译失败；不新增页面或视觉控件，无需额外原型。

## 接口与数据流

### 数据与接口变更

1. **`packages/product-contracts`**：
   - `src/im-task-http.ts`：`meta` 增加 `conversation_id: text.optional()` 与 `thread_root_id: nullableText.optional()`（覆盖 `card`、`goal`、`graph`、`scoped`、`created`、`changed`）；`taskHttp.create` 请求体增加 `thread_root_id: text.nullish()`。
   - `src/task-execution.ts`：`TaskResponsibility` 增加 `conversation_ref?: string`（可选短引用，保持 `conversation.id` 为内部原始 ID）、`thread_root_id?: string | null` 与 `delivery_target?: string`。
   - `src/runtime-control-rpc.ts`：`task` wire schema（L52）同步增加 `conversation_ref: id.optional()`、`thread_root_id: id.nullish()`、`delivery_target: text.optional()`（以及既有可选 `root_node_id`/`root_title`/`root_goal_summary`/`parent_path`/`wait`/`doing_wake`/`unwoken_doing`/`resume_request` 保持一致）。
   - `src/index.ts`：`RelayInput['message']` 可选增加 `thread_root_message_id?: string | null`（或统一经 `metadata.thread_root_message_id` 传递并同步类型声明）。
   - 运行 `pnpm exec tsx scripts/generate-client-contracts.ts` 同步 `GeneratedContracts.swift` 与 `NativeHTTPValidation.js`。
2. **`apps/im-server/src/task-graphs.ts` & `src/messaging.ts`**：
   - `allowed.create` 增加 `"thread_root_id"`；新增 `validateCreateThreadRoot(conversationId, raw)`（按 `threadRootOrFail` 规则校验，失败抛 `TaskGraphError('invalid_arguments', ...)`）与 `liveThreadRoot(doc)`（存活返回根 ID，失效/缺失返回 `null`）。
   - `prepareWaits` 与正式 `create` 事务均在 `initialTaskGraph` 写入 `thread_root_id`；`validateDocument` 在 `doc.thread_root_id != null` 时校验为合法字符串。
   - `summary(doc, node, liveRoot)` 补齐 `conversation_id: doc.conversation_id` 与 `thread_root_id: liveRoot`；`projectNodeCard`、`get`（含 `view="all"` 和 `view="scope"`）、`list`、`focus`、`batchNodes`、`executionSnapshot` 均输出 `thread_root_id: liveRoot`。
   - `apply` 的 `result.feedback` 包含 `conversation_id: doc.conversation_id` 与 `...(liveRoot ? { thread_root_id: liveRoot } : {})`。
   - `persistTaskNotice(id, sender, content, metadata, contextOnlyAgentId?, threadRootId?)` 将 `liveThreadRoot(doc)` 透传至 `insertMessage(..., { system_notice: metadata, publish: false, ...(threadRootId ? { thread_root_id: threadRootId } : {}) })`（覆盖 `persistNotices`、`pauseExecution`、`freezeAgent`）。
   - `messaging.ts::enqueueRelays`：对 `m.sender_type === 'system' && m.system_notice?.kind === 'task_graph'`，若 Agent 在 `attention_actor_ids` 内则放行跳过 `threadAddressesAgent` 过滤，且 L953 排除 `task_graph` 系统消息避免误置 `addressed_to_agent: true`。
   - `messaging.ts::syncTaskContext`（L922）：当 `m.thread_root_message_id` 非空时写入 `metadata.thread_root_message_id`，与在线 `enqueueRelays` 保持一致。
3. **`packages/personal-assistant`**：
   - `src/global-agent.ts`：`task_graph` 入口使用 `this.options.store.toolReferences.splitResolvedTarget(binding.agentId, target)`；若 `base === 'current'`，仅在 `single_thread` 时替换为 `bound`，`global` 时令 `conversationId = undefined` 触发 `conversation_required`。`create` 时若有 `root` 则写入 `commandArgs.thread_root_id = root`；`apply`/`delete` 仅使用 `base` 解析 `conversation_id`，不附加 `thread_root_id`。
   - `src/tool-references.ts`：`projectTaskGraphObject` 将 `thread_root_id` 投影为短消息引用，并在存在 `conversation_id` 或 `conversation.id` 时计算短 `delivery_target`（`<short_chat>` 或 `<short_chat>:<short_root>`），同样应用于 `feedback` 对象（`feedback.conversation_id`、`feedback.thread_root_id`、`feedback.delivery_target`）。
   - `src/inbox.ts`：`systemContextEntry` 从 `input.metadata.thread_root_message_id ?? input.message.thread_root_message_id` 读取 Thread 根消息并投影短引用 `thread_root_message_id` 与 `delivery_target`；同步更新 L669 前缀提示（不与同聊天内 Thread 冲突）。
   - `src/task-execution.ts`：`TaskExecution.snapshot` 保留 `conversation: { id: item.conversation.id }`（供内部作用域对比），同时经 `store.toolReferences` 产出短引用 `conversation_ref`、`thread_root_id`（短引用）与 `delivery_target`（`<short_chat>` 或 `<short_chat>:<short_root>`，前缀与 `conversation_ref` 严格一致）。
4. **`packages/dsh-integration`**：
   - `src/task-execution.ts`：`prompt()` 输出 `conversation_id: task.conversation_ref ?? task.conversation.id` 与 `delivery_target: task.delivery_target ?? (task.conversation_ref ?? task.conversation.id)`（无长短 ID 混用）；更新 Global/SingleThread 结束引导（SingleThread 当 `delivery_target` 包含 Thread 时使用 `send_message(target=delivery_target)` 并以 `NO_REPLY` 收尾）。
   - `src/features/task-graphs.ts`：`apply`（L32）与 `registerTool` `task-feedback`（L49, L53，含内部子 Agent 向父级汇报分支携带 `delivery_target`）与 `src/features/task-graph-schema.ts`（L20-23）全部同步口径。
   - `src/global-mode.ts`：L147（`Threads` 工具列表补入 `task_graph`）与 L157（区分不跨聊天串台与同聊天内默认 `delivery_target` / 顺应用户发言位置）。
5. **`src/IM/frontend` & `src/IM/ios`**：
   - Web 抽取公共辅助 `taskChatPath(conversationId, threadRootId?)`：仅当目标聊天等于任务所属会话且 `thread_root_id` 非空时拼接 `?thread=...`，覆盖 `task-focus-desk.tsx`（`waiting`「回聊天回复」）、`task-detail-drawer.tsx`（顶部/底部回聊链接）、`task-graphs-page.tsx`（顶栏所属会话链接与 `discuss`，`discuss` 写入 `threadDraftKey(chatId, rootId)`）。
   - iOS 更新 `TaskModels.swift`（`TaskGraph`、`TaskSummary` 手写 `init(from:)`、`TaskCardNodeSummary` 手写 `init(from:)` 解码 `thread_root_id`）、统一 `onReference: (String, String, String?) -> Void`（覆盖 `TaskGraphView.swift`、`TasksView.swift` 含 `waiting`「回聊天回复」、`TaskEmbeddedCardsView.swift`、`NanoIMApp.swift`）；`ChatStore` 新增 `threadDrafts: [String: String]`、`appendThreadDraft`、`setThreadDraft` 及 `PendingThreadTarget.fallbackDraft`，`ThreadView` 绑定该草稿并在发送成功后清空，`resolvePendingThreadRoot` 遇失效 Thread 返回 `nil` 时把 `fallbackDraft` 自动回退写入主对话草稿。

### 主流程时序

```mermaid
sequenceDiagram
  participant U as User (Thread root_1 in Chat C)
  participant A as Agent (Global/PA)
  participant PA as PA Gateway
  participant IM as IM Server
  U->>IM: 在 C:root_1 发言
  IM->>A: inbox wake (target = c_short:r_short)
  A->>PA: task_graph(create, target="c_short:r_short", ...)
  PA->>PA: splitResolvedTarget -> conversation_id=C, thread_root_id=root_1
  PA->>IM: task_graph.command(create, conversation_id=C, thread_root_id=root_1)
  IM->>IM: 校验 root_1 属于非外部会话 C 且为顶层消息，保存 document_json.thread_root_id=root_1
  IM->>IM: persistTaskNotice(..., liveThreadRoot(doc)=root_1) 写入 Thread，不刷主时间线
  IM-->>PA: summary { graph_id, conversation_id: C, thread_root_id: root_1 }
  PA-->>A: { graph_id, conversation_id: c_short, thread_root_id: r_short, delivery_target: "c_short:r_short" }
  Note over A: 换窗 / apply / doing 唤醒 / 定时复查后
  A->>PA: task_graph(apply, status="waiting", ...)
  IM-->>PA: feedback { conversation_id: C, thread_root_id: liveThreadRoot(doc) }
  PA-->>A: task-feedback 含短引用 conversation_id="c_short", delivery_target="c_short:r_short"
  A->>PA: send_message(target="c_short:r_short", ...)
  PA->>IM: 回复落回原 Thread C:root_1
```

### Agent Context Engineering（模型可见信息与消费生命周期）

- **Consumer**：Global Agent、PA 与 SingleThread Agent（启用 `task_graph` 工具/Feature 的根会话），以及需要读取任务状态并向父级汇报的内部子 Agent。
- **Context Lifecycle**：
  1. **静态系统提示与工具定义**：
     - `packages/dsh-integration/src/global-mode.ts:147`（`Threads` 段明确列出 `task_graph`）与 `L157`（区分跨聊天固定会话边界与同聊天 Thread 默认/顺应规则）；
     - `packages/dsh-integration/src/features/task-graphs.ts:32`（Feature 静态指导）；
     - `packages/dsh-integration/src/features/task-graph-schema.ts:20-23`（`target` 明确接受 `<chat_id>` 或 `<chat_id>:<root_id>`，含 `current:<root_id>`）；
     - 随包按需加载 Skills：`packages/personal-assistant/assets/skills/nano-ongoing-work/SKILL.md:52`（交付优先 `delivery_target`，同聊天顺应用户发言位置）与 `packages/personal-assistant/assets/skills/nano-proactive-care/SKILL.md:51-53`（夜间/例行基于某 Thread 开卡时使用 `<chat_id>:<root_id>` 作为 `target` 建立轻量关联）。
     均位于静态段或按需 Skill，不引入动态缓存前缀抖动。
  2. **工具返回与延迟注入**：
     - `task_graph(create|apply|get|list)` 回包携带前缀一致的短引用 `conversation_id` + `delivery_target`；
     - `features/task-graphs.ts:49,53`（近端 `task-feedback` 延迟注入，含内部子 Agent 向父级汇报携带 `delivery_target`）；
     - `inbox.ts:665-671`（`task-context` 系统消息携带短引用 `thread_root_message_id`、`delivery_target` 与一致前缀提示）；
     - `dsh-integration/src/task-execution.ts:179-197`（`task-execution` / `task-reminder` 唤醒上下文携带前缀一致的短引用 `conversation_id` 与 `delivery_target`，并为 SingleThread 指引 `send_message(target=delivery_target)` + `NO_REPLY`）。
  3. **换窗与恢复**：换窗后模型通过 `task_graph(get|list)`、`task-context` 或 `task-execution`/`task-reminder` 重新拿到短引用 `delivery_target`，且全部 ID 保持 `<= 8` 字符前缀一致；若原关联 Thread 根消息失效，IM `liveThreadRoot` 自动退回纯会话 `delivery_target`。
- **Before / After 关键差异**：
  - **Before**：`A Task's fixed conversation determines its delivery target.` + `Use each Task's fixed conversation, not the latest chat... {"conversation_id":"c_680dfd"}` + 夜间 Skill 仅传顶层 `conversation_id` → 模型在 Thread 建卡后被强拉回主对话。
  - **After**：静态与近端提醒统一区分“跨聊天边界（固定所属会话）”与“同聊天落点（默认 `delivery_target`，用户正在同聊天另一位置发言则顺应其位置）”，并在全部回包/反馈/唤醒中提供前缀一致的短引用 `delivery_target`。
- **Validation**：自动化测试覆盖组装后的实际 `system prompt`、`task_graph` 工具定义与回包、`task-feedback`、`task-context`、`task-execution`/`task-reminder` 快照，验证所有 ID `<= 8` 字符、前缀一致、无残留冲突文案。

## 五端对齐矩阵

| 平台名称 | 处置方式 | 变更与验证说明 |
|---|---|---|
| `Web` | `shared` | `src/IM/frontend/src/features/tasks/`（`task-focus-desk.tsx`、`task-detail-drawer.tsx`、`task-graphs-page.tsx`）全部回聊与引用入口在 `targetChatId === graph.conversation.id && graph.thread_root_id` 时跳转 `/chat/:id?thread=:root`，引用回聊写入 `threadDraftKey(chatId, rootId)`；跨群不附加源群 Thread；由前端 Vitest 单测覆盖。 |
| `Desktop (macOS)` | `shared` | 桌面主窗口 WebView 共享 `src/IM/frontend` 构建产物，无原生宿主/IPC/托盘变更。 |
| `Desktop (Windows)` | `shared` | 同上，主窗口 WebView 共享前端路由与任务交互，无 Windows 宿主差异。 |
| `iOS` | `native-sync` | 同步生成 `GeneratedContracts.swift` 与 `NativeHTTPValidation.js`；更新 `TaskModels.swift`（三处模型解码）、`TaskGraphView.swift`、`TasksView.swift`、`TaskEmbeddedCardsView.swift`、`NanoIMApp.swift`、`ChatStore.swift`（`threadDrafts` + `fallbackDraft`）与 `ThreadView.swift`；同聊天回聊与引用回聊通过 `pendingThreadTarget` 定位到 Thread 并写入 Thread 草稿，遇本地缓存指向已失效 Thread 时自动回退写入主对话草稿；由契约测试与 Swift 测试覆盖。 |
| `Node (macOS / Windows / Linux)` | `shared` | `packages/personal-assistant`（含内置 Skills）与 `packages/dsh-integration` 为跨三系统共享 TypeScript 代码，统一处理 `splitResolvedTarget` 拆解、短引用映射、提示词与唤醒投递；由 Vitest 回归测试覆盖。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| G1：代码、契约与上下文综合审查 | ① IM 权限/外键/跨群隔离零破坏，创建校验（含 `prepareWaits` 与 `personal-actions` PA 共享群审核路径）与读/回包/通知全路径 `liveThreadRoot` 退化闭合，群聊任务通知不漏推且不误置 `addressed_to_agent`；② PA/DSH 工具 `splitResolvedTarget` 拆解（含外部聊天负向与 `global` 拒 `current`）、8 字符短引用前缀一致、`task-feedback`/`task-context`/`task-execution`（含 SingleThread Thread 交付）与随包内置 Skill 语义一致且无提示词冲突；③ Web/iOS 全部回聊/引用入口定位到 Thread、跨群不串 Thread 且失效草稿不丢失；④ delta-spec 与实现一致。 | `change-code-review` + `agent-context-review`（实施完成后收口阶段） | 同一独立审查者检查完整 diff、受影响包测试输出、`pnpm run check:client-contracts`、实际组装出的模型可见 `system prompt` / `task_graph` 回包 / `task-feedback` / `task-context` / `task-execution` / `task-reminder` 快照（核实 `<= 8` 字符与前缀一致），以及 Web/iOS 对应单元测试证据。 |

## 契约层增量 (delta-spec)

- **IM Task Graphs**：[`docs/specs/im/task-graphs.md`](../../specs/im/task-graphs.md) → [specs/im/task-graphs.md](specs/im/task-graphs.md)（在完整保留既有权限与群任务视图契约的前提下，补充可选轻量 Thread 关联：有效通知落入原 Thread、失效统一退回主时间线、同聊天回聊/引用回聊定位到关联 Thread）。
- **Gateway Task Graphs**：[`docs/specs/gateway/task-graphs.md`](../../specs/gateway/task-graphs.md) → [specs/gateway/task-graphs.md](specs/gateway/task-graphs.md)（在完整保留既有工具定义、SingleThread 与停止控制契约的前提下，补充 `<chat_id>:<root_id>` 统一 target、`delivery_target` 反馈与唤醒契约及不强行拉回主时间线规则）。
- **iOS Client**：[`docs/specs/im/ios-client.md`](../../specs/im/ios-client.md) → `no spec delta`（现有 iOS 任务与 Thread 导航契约已覆盖从任务回聊与 Thread 展示，本次对齐共享任务协议的 `thread_root_id` 回聊与草稿定位）。

## 风险与回退

- **群聊系统通知路由回归风险**：群聊内任务指派给尚未关注该 Thread 的 Agent 时，`enqueueRelays` 若按普通消息的 `threadAddressesAgent` 过滤会漏发实时上下文，或错误置位 `addressed_to_agent: true`。缓解：对 `task_graph` 系统通知按 `attention_actor_ids` 放行且排除 `addressed_to_agent: true`，补群聊单测覆盖。
- **外部会话与失效 Thread 边界风险**：外部会话（飞书/微信）经 `references.arguments()` 还原后含 `external:` 前缀；失效 Thread 若在读路径未过滤会导致 Web 404/iOS 丢草稿/Agent 404。缓解：统一使用 `splitResolvedTarget`、IM 读/写统一过 `liveThreadRoot`、iOS 增加 `fallbackDraft` 回退，补单测覆盖。
- **跨群协作错误拼 Thread 风险**：A 群任务在 B 群更新后 `last_chat_id` 为 B 群，若客户端盲目附加 A 群的 `thread_root_id` 会打开错误位置。缓解：Web 与 iOS 均严格守卫 `targetChatId === graph.conversation.id`。
- **回退方案**：`thread_root_id` 存放在可空 `document_json` 字段内，无不可逆数据库结构变更；如需回退，直接回退代码提交即可，历史已写入该字段的任务图仍完全兼容旧代码读取。

## 一次性部署迁移

无（`document_json` 向后兼容现有 `schema_version: 2`，无数据库表结构迁移、无配置或目录迁移）。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻服务（本 unit 审查基于代码 diff、契约校验与各包自动化测试套件） | N/A | N/A | N/A |

**Review 驱动方式**：通过各受影响包的窄测试与全量相关测试（`packages/product-contracts`、`apps/im-server`、`packages/personal-assistant`、`packages/dsh-integration`、`src/IM/frontend`、`pnpm run check:client-contracts`、`scripts/docs_check.py`、`scripts/check_platform_parity.py`）以及 Swift 单元测试/契约校验验证端到端协议、Context 渲染与前端交互，不需拉起独立生产栈。

**验收前置**：无（仓库内锁定依赖即可运行；若需运行 iOS `swift test` 需本机 Xcode/Swift 工具链）。

## Milestones

单 M1 即可完整闭环：IM、PA、DSH 与客户端共享同一可选 `thread_root_id` / `delivery_target` 字段契约，拆分反而会制造半成品跨层状态。

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | Task Graph 轻量关联 Thread 全栈闭环 | 无 | A | `packages/product-contracts`、`apps/im-server`（含 `personal-actions.ts`）、`packages/personal-assistant`（含内置 Skills）、`packages/dsh-integration`、`src/IM/frontend`（`task-focus-desk`/`task-detail-drawer`/`task-graphs-page`）、`src/IM/ios`（`TaskModels`/`TaskGraphView`/`TasksView`/`TaskEmbeddedCardsView`/`NanoIMApp`/`ChatStore`/`ThreadView`） | `[reviewer]` ① 在 Thread 内建卡或事后基于 Thread 建卡后，任务权限与本群/焦点台列表仍按所属聊天聚合，状态系统通知落入该 Thread 而不刷主时间线；② 无效/跨聊天/外部聊天 Thread 建卡被清晰拒绝，原关联 Thread 失效时任务读写正常、通知与回聊平滑回退主时间线；③ 关联 Thread 的任务汇报/等待提问/换窗与 `doing`/定时唤醒默认回该 Thread（含 Global 与 SingleThread），未关联 Thread 的任务在同聊天 Thread 讨论时不被强行拉回主对话，用户主动在主对话或另一 Thread 提及时顺应当前位置；④ Web/Desktop/iOS 全部回聊入口（含焦点台 `waiting`「回聊天回复」与聊天活卡片详情引用回聊）定位到关联 Thread、跨群不串 Thread 且失效不丢草稿。<br>`[worker]` ① `product-contracts` 构建通过且 `pnpm run check:client-contracts` 绿；② `apps/im-server` 单测覆盖 `create`（含 `prepareWaits`、`personal-actions` PA 共享群审核路径）、群聊未关注 Agent 接收任务通知且不误置 `addressed_to_agent`、`liveThreadRoot` 失效退化（读/回包/反馈/通知）及 `syncTaskContext` 透出 `thread_root_message_id`；③ `packages/personal-assistant` 与 `packages/dsh-integration` 单测覆盖 `splitResolvedTarget`（含外部聊天 `<external_chat>:<root>` 负向与 `global` 拒 `current`）、短引用 `conversation_id`/`delivery_target` 前缀一致、`task-feedback`/`task-context`/`task-execution`/`task-reminder` 与 `SingleThread` 唤醒提示及随包 Skills 同步；④ `src/IM/frontend` 单测覆盖 `task-focus-desk`/`task-detail-drawer`/`task-graphs-page` 回聊带 `?thread=`、写 `threadDraftKey` 与跨群守卫；⑤ iOS 全调用方同步更新、通过本地 Swift 测试与契约校验（或明确记录工具链限制）；⑥ `docs_check.py` 与 `check_platform_parity.py` 通过。 |
