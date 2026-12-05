# bugfix-878: Task Graph 轻量关联 Thread 与防跳回主对话 — 技术方案

> 对齐: [incident.md](incident.md)

## Changelog

## 现状分析

### 涉及范围

- **共享契约（`packages/product-contracts`）**：`src/im-task-http.ts`（HTTP/RPC 任务图请求与响应结构）、`src/task-execution.ts`（`TaskResponsibility` 执行快照类型）；同步生成的 `src/IM/ios/NanoIM/Client/GeneratedContracts.swift` 与 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`（由 `scripts/generate-client-contracts.ts` 生成）。
- **IM 中心服务（`apps/im-server`）**：`src/task-graphs.ts`（任务图建卡、文档校验、摘要/列表/详情投影、通知持久化、feedback 回包）、`src/messaging.ts`（`persistTaskNotice`、`enqueueRelays`、`syncTaskContext`）、`src/threads.ts`（复用顶层 Thread 根消息校验语义）。
- **PA 网关与工具路由（`packages/personal-assistant`）**：`src/global-agent.ts`（`task_graph` 工具入参拆解 `<chat_id>:<root_id>`）、`src/tool-references.ts`（短引用编解码与 `thread_root_id` / `delivery_target` 投影）、`src/inbox.ts`（`task-context` 系统消息投影）、`src/task-execution.ts`（`TaskExecution.snapshot` 透出 `thread_root_id` / `delivery_target`）、随包内置 Skills `assets/skills/nano-ongoing-work/SKILL.md` 与 `assets/skills/nano-proactive-care/SKILL.md`。
- **DSH 集成与提示词（`packages/dsh-integration`）**：`src/global-mode.ts`（系统提示词投递规则）、`src/features/task-graphs.ts`（Feature 引导与 `task-feedback` 延迟上下文注入）、`src/features/task-graph-schema.ts`（工具参数描述）、`src/task-execution.ts`（`doing` 唤醒与定时复查提示词）。
- **前端与原生客户端（`src/IM/frontend`、`src/IM/ios`）**：Web/Desktop 任务详情回聊与引用回聊（`task-detail-drawer.tsx`、`task-graphs-page.tsx`），iOS 任务模型与回聊跳转（`TaskModels.swift`、`TaskGraphView.swift`、`NanoIMApp.swift`、`ChatStore.swift`、`ThreadView.swift`）。

### 既有约束

- **跨包依赖边界（`SPEC.md` / `AGENTS.md`）**：PA 可依赖 `channels` 与 `product-contracts`；IM 仅依赖 `product-contracts`；`dsh-integration` 仅通过公开 DSH exports 接入；不跨包相对路径绕过。
- **固定会话访问边界（`docs/specs/im/task-graphs.md`、`docs/specs/gateway/task-graphs.md`）**：`conversation_id` 是权限、空间隔离、成员写权限、「本群任务」与 SingleThread 作用域的唯一锚点，绝不因关联 Thread 而改变任务访问范围或分裂权限。
- **8 字符短引用约束（`packages/personal-assistant/src/tool-references.ts`）**：Agent 工具侧暴露的所有原子 ID 保持 `<= 8` 字符短引用，复合目标继续沿用 `<short_chat>:<short_root>` 语法。
- **客户端契约同步（`scripts/generate-client-contracts.ts`）**：修改 `im-task-http.ts` 后须同步运行契约生成器并保持 `pnpm run check:client-contracts` 通过。

### 可复用能力

- **`splitThreadTarget` / `joinThreadTarget` / `ToolReferences`（`packages/personal-assistant/src/tool-references.ts`）**：**直接复用**。`inbox`、`send_message`、`read_messages`、`search_messages`、`threads` 已全面复用该短引用与复合 target 编解码；仅 `task_graph` 边界尚未接入。
- **`messages.thread_root_id` 与 `recordThreadDelivery`（`apps/im-server/src/message-records.ts`、`src/threads.ts`）**：**直接复用**。`message-records.ts:417-460` 对带 `thread_root_id` 的内部消息已自动跳过主时间线 `last_message_preview` 与主时间线 `unread_count` 累加；`threads.ts:27` 对 `sender_type === 'system'` 自动跳过 `thread_follows` 强关注与未读红点轰炸；`records.event()` 自动在 `message.created` 中带出 `thread_root_message_id`。
- **Web 与 iOS 既有 Thread 深链路由**：**直接复用**。Web 已有 `/chat/:id?thread=:root` 与 `threadDraftKey(conversationId, rootId)`（`thread-column.tsx:115`）；iOS 已有 `chat.pendingThreadTarget = .init(conversationID: id, rootMessageID: rootID)`（`NanoIMApp.swift:487`）。

### 相关历史

- `feat-849-thread-unread-navigation`：在私聊与群聊落地了统一的 `<chat_id>:<root_id>` Thread 语义与前端/iOS 深链路由，但未同步扩展 `task_graph`。
- `feat-805` / `feat-785`：确立了单卡根 `mode: "none"`、聚焦台与 `task-feedback` 固定所属会话交付规则，是本次提示词冲突的来源基线。

## 架构总览

```mermaid
flowchart LR
  Agent["Global / PA / SingleThread Agent"] -->|"target: c_xxx or c_xxx:root_id"| PA["PA Gateway (global-agent.ts + tool-references.ts)"]
  PA -->|"conversation_id + optional thread_root_id"| IM["IM Server (task-graphs.ts + messaging.ts)"]
  IM -->|"document_json.thread_root_id (nullable)"| DB[("task_graphs + messages")]
  IM -->|"system notice -> thread_root_id (graceful fallback)"| DB
  IM -->|"summary/get/list/focus/feedback/snapshot + thread_root_id"| PA
  PA -->|"delivery_target: short chat or chat:root"| DSH["dsh-integration Prompts & Context"]
  DSH --> Agent
  IM -->|"thread_root_id in taskHttp"| Clients["Web / Desktop / iOS Back-to-Chat"]
```

- **Before**：`task_graph` 丢弃/拒绝 `:root_id`，`document_json` 无 Thread 字段，系统通知恒发主时间线，`task-feedback`/`task-execution`/`global-mode` 只暴露顶层 `conversation_id` 并强压模型发回主会话，Web/iOS 回聊只打开主时间线。
- **After**：权限与列表归属仍 100% 锁定纯 `conversation_id`；`document_json` 增加可选 `thread_root_id`；PA 边界双向映射 `target` ↔ `{conversation_id, thread_root_id}` 并提供短引用 `delivery_target`；任务通知默认写入有效关联 Thread（失效则退回主时间线）；上下文提示区分“不跨聊天串台”与“同聊天内默认回关联 Thread、顺应用户当前发言位置”；Web/iOS 回聊优先定位关联 Thread。

## 关键决策

### D1. 底层正交存储 `conversation_id` + 可选 `document_json.thread_root_id`，不把 `conversation_id` 改成复合字符串

**结论**：`task_graphs.conversation_id` 保持纯 `conversations.id`；可选软关联 `thread_root_id: string | null` 存于 `document_json`（保持 `schema_version: 2`），不在 SQLite 新增列或破坏性迁移。

- **理由**：`conversation_id` 是外键（`task_node_chat_activity`、`task_context_index`）、成员鉴权（`conversationAccess`）、本群任务聚合和 SingleThread 绑定的唯一锚点；按已对齐体验，Thread 不作为独立权限或列表筛选条件，也无按 `thread_root_id` 做 SQL 过滤的诉求。放进 `document_json` 与旧图天然零迁移兼容（缺省视为 `null`），并被 `get`/`list`/`focus`/`pauseExecution`/`freezeAgent`/`persistNotices` 自动读取。
- **拒绝备选**：将 `conversation_id` 扩展为 `c_xxx:root_id` 会破坏全部外键与鉴权查询，且把“权限归属”和“讨论落点”两个正交概念耦合。
- **风险**：无索引按 `thread_root_id` 反查任务图；当前所有查询均先按权限范围与 `conversation_id` 读图，不存在性能瓶颈。

### D2. 创建时严格校验显式 `thread_root_id`，后续运行期宽容退化

**结论**：`action="create"` 显式传入 `thread_root_id`（含由 `target="<chat>:<root>"` 拆出）时，校验目标会话为非外部会话且该消息为同会话下存在的合法顶层消息（与 `threadRootOrFail` 一致），无效时返回清晰 `TaskGraphError('invalid_arguments', ...)`；后续 `apply` / `delete` / `pauseExecution` / `freezeAgent` 持久化系统通知时，动态检查该 `thread_root_id` 是否仍存在且合法，失效时自动回退到主时间线（`undefined`），不阻断任务读写。

- **理由**：创建时拦截跨会话或无效消息 ID 可防止跨聊错绑和静默误导；运行期宽容退化契合“软关联不死锁、根消息失效不影响任务操作”的体验约定。
- **拒绝备选**：在 `apply`/`delete` 传入 `target="<chat>:<root>"` 时自动改写原图的 `thread_root_id`——容易因一次顺手更新意外漂移默认落点；但 `global-agent.ts` 在 `apply`/`delete` 上仍允许传入 `<chat>:<root>` 并安全拆出 `conversation_id` 作为讨论来源，不再报错。
- **额外边界**：`messaging.ts::enqueueRelays` 对群聊内带 `thread_root_id` 的消息原本受 `threadAddressesAgent`（需已关注该 Thread）过滤；对 `sender_type === 'system' && system_notice?.kind === 'task_graph'`，只要 Agent 属于 `attention_actor_ids` 且具备会话访问权，就允许正常投递任务上下文，避免群内新指派给尚未关注该 Thread 的 Agent 丢失实时任务通知。

### D3. Agent 工具表面统一复合 `target` + 回包显式提供 `delivery_target`，消除 Prompt 冲突

**结论**：`task_graph` 工具入参 `target` 复用 `<chat_id>` / `<chat_id>:<root_id>`（含 `single_thread` 的 `current:<root_id>`）；工具结果、任务 `feedback`、`task-context` 与 `task-execution` 均保留 `conversation_id`（归属）并新增 `delivery_target`（短引用 `<chat>` 或 `<chat>:<root>`）；统一改写 `global-mode.ts`、`features/task-graphs.ts`、`task-execution.ts` 与随包 `nano-ongoing-work` / `nano-proactive-care` Skill 文案。

- **理由**：与 `inbox`、`send_message`、`read_messages`、`threads` 寻址语法完全一致；模型无需自行拼接或猜测，看到 `delivery_target` 即可直接传给 `send_message`；同时显式区分“不跨聊天串台（固定所属会话）”与“同聊天内默认回 `delivery_target`、若用户正在同聊天另一 Thread/主时间线发言则顺应用户当前位置回复”。
- **拒绝备选**：只改 Prompt 文案而不让 Task 记住 `thread_root_id`——上下文换窗、夜间开卡或定时复查唤醒后，模型失去原 Thread 记忆仍会退回主对话，且任务系统通知仍会刷屏主对话。

### D4. Web / Desktop / iOS 复用既有 Thread 路由与草稿能力完成回聊定位

**结论**：仅在目标聊天等于任务所属会话（`targetChatId === graph.conversation.id`）且 `graph.thread_root_id` 非空时，回聊与「回聊天讨论并引用」打开对应 Thread 并将引用写入该 Thread 草稿；跨群协作（`last_chat_id !== graph.conversation.id`）保持回该群主聊天，不错误拼接源群的 `thread_root_id`。

- **理由**：跨群讨论公开任务时 `last_chat_id` 是 B 群而 `thread_root_id` 属于 A 群，必须严格按 `targetChatId === graph.conversation.id` 守卫。不新增任何新页面或配置控件，因此无需额外前端原型。

## 接口与数据流

### 数据与接口变更

1. **`packages/product-contracts/src/im-task-http.ts`**：
   - `meta` 增加 `thread_root_id: nullableText.optional()`（覆盖 `card`、`goal`、`graph`、`scoped`、`created`、`changed`）。
   - `taskHttp.create` 请求体增加 `thread_root_id: text.nullish()`。
   - 运行 `pnpm exec tsx scripts/generate-client-contracts.ts` 同步 `GeneratedContracts.swift` 与 `NativeHTTPValidation.js`。
2. **`packages/product-contracts/src/task-execution.ts`**：
   - `TaskResponsibility` 增加 `thread_root_id?: string | null` 与 `delivery_target?: string`。
3. **`apps/im-server/src/task-graphs.ts` & `src/messaging.ts`**：
   - `allowed.create` 增加 `"thread_root_id"`；`initialTaskGraph` 写入 `thread_root_id: resolvedThreadRoot ?? null`；`summary(doc)` 与 `projectNodeCard`、`get()` 透出 `thread_root_id: doc.thread_root_id ?? null`。
   - `apply` 的 `result.feedback` 保持 `conversation_id: doc.conversation_id`，并在存在有效 `doc.thread_root_id` 时附带 `thread_root_id: doc.thread_root_id`。
   - `persistTaskNotice(id, sender, content, metadata, contextOnlyAgentId?, threadRootId?)` 将合法有效 `threadRootId` 透传给 `insertMessage(..., { system_notice: metadata, publish: false, ...(threadRootId ? { thread_root_id: threadRootId } : {}) })`。
   - `enqueueRelays` 对 `task_graph` 系统通知，若 Agent 在 `system_notice.attention_actor_ids` 内，不受群 Thread `threadAddressesAgent` 过滤阻断。
4. **`packages/personal-assistant/src/global-agent.ts`、`tool-references.ts`、`inbox.ts`、`task-execution.ts`**：
   - `global-agent.ts`：`task_graph` 入口使用 `splitThreadTarget` 拆解 `target`（支持 `current:<root_id>` 解析到 `bound`）；`create` 时将拆出的 `root` 传为 `thread_root_id`（且若显式传入 `thread_root_id` 也透传）；`apply`/`delete` 仅取 `base` 作为 `conversation_id`。
   - `tool-references.ts`：`arguments` 已对 `target` 做 `resolveTarget`（可同时还原短 chat 与短 message ID）；`projectTaskGraphObject` 对 `thread_root_id` 编为短消息引用，并在含 `conversation_id` 或 `conversation.id` 时计算短 `delivery_target`（`<short_chat>` 或 `<short_chat>:<short_root>`），同步覆盖 `feedback`。
   - `inbox.ts`：`systemContextEntry` 当 `input.message.thread_root_message_id` 存在时，投影 `thread_root_message_id` 与 `delivery_target` 进入 `task-context` JSON。
   - `task-execution.ts`：`TaskExecution.snapshot` 保留 `thread_root_id` 并通过 `store.toolReferences.targetRef` 产出 `delivery_target`。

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
  PA->>IM: task_graph.command(create, conversation_id=C, thread_root_id=root_1)
  IM->>IM: 校验 root_1 属于 C 且为顶层消息，保存 document_json.thread_root_id=root_1
  IM->>IM: persistTaskNotice(..., thread_root_id=root_1) 写入 Thread，不刷主时间线
  IM-->>PA: { graph_id, conversation_id: C, thread_root_id: root_1 }
  PA-->>A: { graph_id, conversation_id: c_short, thread_root_id: r_short, delivery_target: "c_short:r_short" }
  Note over A: 换窗 / apply / doing 唤醒 / 定时复查后
  A->>PA: task_graph(apply, status="waiting", ...)
  PA-->>A: task-feedback 含 delivery_target="c_short:r_short"
  A->>PA: send_message(target="c_short:r_short", ...)
  PA->>IM: 回复落回原 Thread C:root_1
```

### Agent Context Engineering（模型可见信息与消费生命周期）

- **Consumer**：Global Agent、PA 与 SingleThread Agent（仅限启用 `task_graph` 工具/Feature 的根会话；普通内部子 Agent 仍只向父级汇报，不直接对外 `send_message`）。
- **Context Lifecycle**：
  1. **静态系统提示与工具定义**：`global-mode.ts:157`、`features/task-graphs.ts:32`、`features/task-graph-schema.ts:20-23`、按需加载的 `nano-ongoing-work/SKILL.md` 与 `nano-proactive-care/SKILL.md`。不新增缓存前缀破坏字段（均位于静态系统段）。
  2. **工具返回与延迟注入**：`task_graph(create|get|list|apply)` 结果与 `task-feedback`（`features/task-graphs.ts:46-56`）、`task-context`（`inbox.ts:665-671`）、`task-execution`/`task-reminder`（`dsh-integration/src/task-execution.ts:179-197`）携带 `delivery_target`（短引用 `<chat>` 或 `<chat>:<root>`）。
  3. **换窗与恢复**：换窗后模型调用 `task_graph(get|list)` 或收到 `task-execution`/`task-reminder`/`task-context` 时，重新获得 `delivery_target`，不会因为忘记原 Thread 而退回主对话。
- **Before / After 关键差异**：
  - **Before**：`A Task's fixed conversation determines its delivery target.` + `Use each Task's fixed conversation, not the latest chat... {"conversation_id":"c_680dfd"}` → 模型在 Thread 中被压迫切回主对话 `c_680dfd`。
  - **After**：`For Task-driven updates, stay inside the Task's fixed conversation: use the Task's delivery_target (including its associated thread) by default; when a human is actively discussing that Task in the main timeline or another thread of the same conversation, reply where the human spoke rather than pulling them back to the main timeline.` + 载荷同时带 `conversation_id`（会话权限归属）与 `delivery_target`（默认投递目标）。
- **Interactions**：与 `Threads` 段（`global-mode.ts:146-151`）消除矛盾；与跨聊天隔离（防止把 A 群任务发到 B 群）完全兼容；与 `ToolReferences` 8 字符引用和无摘要换窗兼容。
- **Validation**：覆盖 `dsh-integration` 的 `task-feedback`、`task-reminder`、system prompt 断言，及 `personal-assistant` 的 `task_graph` 编解码与 `inbox`/`task-context` 投影测试。

## 五端对齐矩阵

| 平台名称 | 处置方式 | 变更与验证说明 |
|---|---|---|
| `Web` | `shared` | `src/IM/frontend/src/features/tasks/`（`task-detail-drawer.tsx`、`task-graphs-page.tsx`）在 `targetChatId === graph.conversation.id && graph.thread_root_id` 时，回聊与「回聊天讨论并引用」跳转 `/chat/:id?thread=:root` 并将引用写入 `threadDraftKey(chatId, rootId)`；由前端 Vitest 单测覆盖。 |
| `Desktop (macOS)` | `shared` | 桌面主窗口 WebView 共享 `src/IM/frontend` 构建产物，无原生宿主/IPC/托盘变更。 |
| `Desktop (Windows)` | `shared` | 同上，主窗口 WebView 共享前端路由与任务交互，无 Windows 宿主差异。 |
| `iOS` | `native-sync` | 同步生成 `GeneratedContracts.swift` 与 `NativeHTTPValidation.js`；更新 `TaskModels.swift`、`TaskGraphView.swift`、`NanoIMApp.swift`、`ChatStore.swift`、`ThreadView.swift`，回聊与引用回聊在 `targetChatID == graph.conversation.id` 且存在 `thread_root_id` 时通过 `pendingThreadTarget` 定位到该 Thread 并填入 Thread 草稿；由契约测试与 Swift 测试覆盖。 |
| `Node (macOS / Windows / Linux)` | `shared` | `packages/personal-assistant` 与 `packages/dsh-integration` 为跨三系统共享 TypeScript 代码，统一处理 `target` 拆解、短引用映射、提示词和内置 Skill 更新；由 Vitest 回归测试覆盖。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| G1：代码、契约与上下文综合审查 | ① IM 权限/外键/跨群隔离零破坏，创建校验与运行期退化闭合，群任务通知不漏推；② PA/DSH 工具入参拆解、8 字符短引用、`task-feedback`/`task-context`/`task-execution` 与随包内置 Skill 语义一致且无提示词冲突；③ Web/iOS 回聊定位到 Thread 且跨群不串 `thread_root_id`；④ delta-spec 与实现一致。 | `change-code-review` + `agent-context-review`（实施完成后收口阶段） | 同一独立审查者检查完整 diff、受影响包测试输出、`pnpm run check:client-contracts`、模型可见 system prompt / `task-feedback` / `task-execution` / `task-context` 载荷快照，以及 Web/iOS 对应单元测试证据。 |

## 契约层增量 (delta-spec)

- **IM Task Graphs**：[`docs/specs/im/task-graphs.md`](../../specs/im/task-graphs.md) → [specs/im/task-graphs.md](specs/im/task-graphs.md)（补充任务图可选轻量关联 Thread：系统通知默认落入有效关联 Thread、失效回退主时间线、同聊天回聊/引用回聊定位到关联 Thread，归属/权限/本群列表保持会话级）。
- **Gateway Task Graphs**：[`docs/specs/gateway/task-graphs.md`](../../specs/gateway/task-graphs.md) → [specs/gateway/task-graphs.md](specs/gateway/task-graphs.md)（补充 `task_graph` 接受 `<chat_id>:<root_id>` 统一 target 与 `delivery_target` 反馈约定，以及“不因任务归属主对话而将同聊天 Thread 对话强行拉回主时间线”的交付契约）。
- **iOS Client**：[`docs/specs/im/ios-client.md`](../../specs/im/ios-client.md) → `no spec delta`（现有 iOS 任务与 Thread 导航契约已覆盖从任务回聊与 Thread 展示，本次对齐共享任务协议的 `thread_root_id` 回聊定位）。

## 风险与回退

- **群聊系统通知路由回归风险**：群聊内任务指派给尚未关注该 Thread 的 Agent 时，`enqueueRelays` 若按普通消息的 `threadAddressesAgent` 过滤会漏发实时上下文。缓解：对 `task_graph` 系统通知按 `attention_actor_ids` 放行，并补群聊单测覆盖。
- **跨群协作错误拼 Thread 风险**：A 群任务在 B 群更新后 `last_chat_id` 为 B 群，若客户端盲目附加 A 群的 `thread_root_id` 会打开错误位置。缓解：Web 与 iOS 均要求 `targetChatId === graph.conversation.id` 才附加 `thread_root_id`。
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
| M1 | Task Graph 轻量关联 Thread 全栈闭环 | 无 | A | `packages/product-contracts`、`apps/im-server`、`packages/personal-assistant`（含内置 Skills）、`packages/dsh-integration`、`src/IM/frontend`、`src/IM/ios` | `[reviewer]` ① 在 Thread 内建卡或事后基于 Thread 建卡后，任务权限与本群/焦点台列表仍按所属聊天聚合，状态系统通知落入该 Thread 而不刷主时间线；② 无效/跨聊天 Thread 建卡被清晰拒绝，原关联 Thread 失效时任务读写正常且通知平滑回退主时间线；③ 关联 Thread 的任务汇报/等待提问/换窗唤醒默认回该 Thread，未关联 Thread 的任务在同聊天 Thread 讨论时不被强行拉回主对话，用户主动在主对话或另一 Thread 提及时顺应当前位置；④ Web/Desktop/iOS 同聊天回聊与引用回聊定位到关联 Thread 且跨群不串 Thread。<br>`[worker]` ① `product-contracts` 构筑通过且 `pnpm run check:client-contracts` 绿；② `apps/im-server`、`packages/personal-assistant`、`packages/dsh-integration`、`src/IM/frontend` 新增/更新单测全绿（含群聊未关注 Agent 接收任务通知、失效 Thread 退化、短引用 `delivery_target`、Prompt 文本与随包 Skill 同步、Web 回聊带 `?thread=` 与 `threadDraftKey`）；③ iOS `TaskModels`/`TaskGraphView`/`NanoIMApp`/`ThreadView` 同步更新并通过本地 Swift 校验或明确记录工具链覆盖范围；④ `docs_check.py` 与 `check_platform_parity.py` 通过。 |
