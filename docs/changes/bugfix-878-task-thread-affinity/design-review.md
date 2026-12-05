# bugfix-878: Task Graph 轻量关联 Thread 与防跳回主对话 — Design Review

## Round 1

### Metadata
- **reviewer**: Independent Design Reviewer (`change-design-reviewer`, subagent `63489dc0-b441-4b03-8f7a-7fcd9683b23a`)
- **target**: `bugfix-878-task-thread-affinity` @ frozen commit `2cb16fbf6` (`/Users/czj/Repos/nano-multiagent/.worktrees/bugfix-878-task-thread-affinity`)
- **review_mode**: `full`
- **mode_reason**: Gate 2 Round 1 首次独立设计审查，覆盖全栈需求、跨包协议与代码接线、Agent Context 消费链、五端对齐、delta-spec 与 Milestone 退出标准。
- **started_at**: `2026-12-05T16:55:14Z`
- **completed_at**: `2026-12-05T17:02:55Z`
- **duration**: `7m41s`

### Verdict
- **Status**: `Issues Found`
- **Issue Counts**: `4 CRITICAL` / `3 WARNING` / `3 Recommendations`

---

### Coverage 与证据

#### 1. 现状断言与跨层代码核对
独立核验了冻结 worktree `2cb16fbf6` 内以下真实产品组装入口与规范：
- **共享契约与生成器**：`packages/product-contracts/src/im-task-http.ts`、`src/task-execution.ts`、`src/index.ts`（`RelayInput`）、`src/runtime-control-rpc.ts`（`product.task_execution.snapshot`）、`src/runtime-product-call.ts`、`scripts/generate-client-contracts.ts`。
- **IM 中心服务**：`apps/im-server/src/task-graphs.ts`、`src/messaging.ts`、`src/threads.ts`、`src/message-records.ts`、`src/notification-projector.ts`、`src/personal-agent.ts`、`src/personal-actions.ts`、`src/gateway.ts`、`src/schema.sql`。
- **PA 网关与工具路由**：`packages/personal-assistant/src/global-agent.ts`、`src/tool-references.ts`、`src/inbox.ts`、`src/task-execution.ts`、`src/task-context.ts`、`src/personal-assistant.ts`、`src/single-thread.ts`、`src/store.ts`、`assets/skills/nano-ongoing-work/SKILL.md`、`assets/skills/nano-proactive-care/SKILL.md`。
- **DSH 集成与提示词**：`packages/dsh-integration/src/global-mode.ts`、`src/features/task-graphs.ts`、`src/features/task-graph-schema.ts`、`src/task-execution.ts`、`src/task-context.ts`。
- **Web / Desktop 与原生 iOS**：`src/IM/frontend/src/features/tasks/`（`task-detail-drawer.tsx`、`task-graphs-page.tsx`、`task-focus-desk.tsx`、`group-task-panel.tsx`）、`src/IM/frontend/src/features/chat/`（`chat-workspace-page.tsx`、`thread-column.tsx`）、`src/IM/ios/NanoIM/Features/Tasks/`（`TaskModels.swift`、`TaskGraphView.swift`、`TasksView.swift`）、`src/IM/ios/NanoIM/Features/Chat/`（`TaskEmbeddedCardsView.swift`、`ChatStore.swift`、`ConversationView.swift`、`ThreadView.swift`）、`src/IM/ios/NanoIM/App/NanoIMApp.swift`。
- **文档与一致性检查**：`docs/specs/im/task-graphs.md`、`docs/specs/gateway/task-graphs.md`、`docs/specs/im/ios-client.md`；已运行 `python3 scripts/docs_check.py` 与 `python3 scripts/check_platform_parity.py` 均通过。

核对发现设计方案的整体架构方向正确（`D1` 将 `thread_root_id` 正交存放在 `document_json` 而保持 `task_graphs.conversation_id` 为唯一权限/归属锚点），但在 **4 处关键跨层接口/数据流接线** 上存在与真实代码不符的断裂（见 `R1-C1`–`R1-C4`）。

#### 2. 需求覆盖与用户约束
对照 `incident.md` 的两条核心 Requirement 与全部 5 个 Scenario：
- **权限与聚合保持会话级**：由 `D1` 严格兑现，不破坏外键、`conversationAccess`、「本群任务」与焦点台。
- **Thread 建卡与通知不刷主时间线**：`message-records.ts:417-460` 与 `threads.ts:27`、`notification-projector.ts:403-409` 确已天然跳过主时间线预览/未读与系统通知弹窗，复用准确。
- **原 Thread 失效时系统通知与回聊平滑退化**：设计只在持久化系统通知处校验存活，遗漏了只读/回包层与 Web/iOS 客户端回聊退化（`R1-C1`、`R1-C4`）。
- **任务推进/换窗不拉回主对话**：`Global` 模式 `create`/`apply` 漏 `delivery_target`、`task-execution` 漏透出与短/长 ID 混用、`SingleThread` 唤醒未指导显式投递 Thread（`R1-C1`、`R1-C3`、`R1-W2`）。

#### 3. 架构判断（职责、依赖方向、抽象与复用）
- **职责与依赖方向**：IM 持有任务图与 Thread 根消息权威、PA 持有短引用与目标编解码、DSH 持有模型提示词与反馈/唤醒装配、前端/iOS 仅消费 `thread_root_id` 做路由定位——完全遵守 `AGENTS.md` / `SPEC.md` 跨包边界，不新增第二套循环或跨层私有依赖。
- **已有能力复用**：复用了 `messages.thread_root_id`、`recordThreadDelivery`、`threadRootOrFail`、`ToolReferences`、Web `/chat/:id?thread=` + `threadDraftKey`、iOS `pendingThreadTarget`，无冗余机制。但 `global-agent.ts` 处错选了 `splitThreadTarget` 而非既有 `splitResolvedTarget`（`R1-C2`），iOS 端缺少 `ChatStore` 的 Thread 草稿承载机制（`R1-C4`）。
- **原型边界判断**：本 unit 不新增页面、交互控件或视觉样式，仅复用既有回聊按钮与 Thread 路由，不需 `prototype.html`；判断合规。
- **一次性部署迁移**：`document_json` 新增可空 `thread_root_id` 兼容 `schema_version: 2`，确无一次性迁移需求。

#### 4. Agent Context Review（设计模式结论）
沿 Global / PA / SingleThread 根会话及内部子 Agent 的上下文消费链核验了静态系统提示、工具 Schema、工具回包、`task-feedback`、`task-context`、`task-execution`/`task-reminder` 与随包内置 Skills：
- **已确认方案缺陷**：
  1. `task_graph(create|apply)` 顶层回包缺少 `conversation_id`，模型无法直接得到 `delivery_target`（`R1-C1`）。
  2. `task-execution`/`task-reminder` 载荷在 `dsh-integration/src/task-execution.ts:183-191` 未透出 `delivery_target`，且 `conversation.id` 为原始长 ID、与 8 字符短引用 `delivery_target` 冲突，易误导模型（`R1-C3`）。
  3. `SingleThread` 模式下任务 `doing`/定时唤醒没有引导模型用 `send_message(target=delivery_target)` + `NO_REPLY`，回复仍会落回主时间线（`R1-C3`）。
  4. `global-mode.ts:147`、`features/task-graphs.ts:49,53`、`inbox.ts:669` 与 `nano-proactive-care`/`nano-ongoing-work` 技能的辅助文案残留“固定会话/未列 `task_graph`”冲突（`R1-W2`）。
- **实现后需观察的输入与行动**：建议在实施后检查完整组装出的 `system prompt`、`task_graph(create|apply|get)` 回包、`task-feedback`、`task-context` 与 `task-execution`/`task-reminder` 出站载荷，确认所有会话/消息引用均为 `<= 8` 字符且 `conversation_id` 与 `delivery_target` 前缀一致（见 `R1-R1`）。

#### 5. Delta-Spec、审查安排与 Milestone 核对
- **Delta-Spec**：两个 delta-spec 锚定了正确的 canonical 目标文件，但 `MODIFIED Requirements` 均遗漏了 canonical spec 中仍然适用的原有正文与 Scenarios（`R1-W1`）。
- **本次审查安排**：单组 `change-code-review` + `agent-context-review` 与改动范围匹配，未缺漏必要专项；但 `Runbook for Reviewer` 与 M1 范围需同步补齐漏列的 Web/iOS 文件及 PA 共享群审核建卡路径（`R1-C4`、`R1-W3`）。
- **Milestone**：单 M1 划分合理，无并行冲突；退出标准需随上述 CRITICAL/WARNING 修复补充对应验证项。

---

### 历史问题闭环
N/A（Round 1 首次审查）。

---

### Issues

#### `R1-C1` [CRITICAL] IM `summary(doc)` 缺 `conversation_id` 导致 `create`/`apply` 无 `delivery_target`，且读路径/回包未过滤失效 `thread_root_id` 导致回聊与 Agent 投递无法平滑退化
- **位置**：`design.md`（D2、`接口与数据流` §3-§4、`主流程时序`）、`apps/im-server/src/task-graphs.ts:476-499, 876-882, 953-957, 1038-1045, 1284-1313, 1524-1596`、`packages/product-contracts/src/im-task-http.ts:20`。
- **证据**：
  1. `apps/im-server/src/task-graphs.ts:476-499` 的 `summary(d)` **不包含 `conversation_id` 也不包含 `conversation`**；`create`（L876/881/1038）与 `apply`（L953/1038）的顶层返回值仅来自 `summary(doc)`。因此 `design.md` 时序图（L118-119）及 §4（L100："在含 `conversation_id` 或 `conversation.id` 时计算短 `delivery_target`"）在 `create` / `apply` 顶层结果上不会触发，`tool-references.ts` 产不出 `delivery_target`。
  2. `design.md` D2（L64）仅在写系统通知时动态检查 `doc.thread_root_id` 是否仍存活，但 `summary`、`get`、`list`、`focus`、`apply` `feedback` 与 `executionSnapshot` 均未检查存活。当原 Thread 根消息失效（删除/不可用）后：
     - Web 跳往 `/chat/:id?thread=<stale_root>` 并把引用写入 `threadDraftKey(chatId, stale_root)`；真实代码 `src/IM/frontend/src/features/chat/components/thread-column.tsx:96-98` 遇 404 直接进入 `denied = true` 不可用态并隐藏输入区，草稿滞留死 Thread、无法平滑回退主时间线；
     - iOS `ChatStore.swift:654-666` 的 `resolvePendingThreadRoot` 遇 404 返回 `nil` 留在主对话，但引用已写入 Thread 草稿而主对话草稿为空，造成丢草稿；
     - Agent 收到含死根 ID 的 `delivery_target`，调用 `send_message` 会被 `messaging.ts:737` `threadRootOrFail` 直接 404 拒绝。
- **未修后果**：直接违背 `incident.md`「已有任务的原 Thread 失效时系统通知与回聊平滑回退到该聊天的默认主时间线」验收标准，且 `create`/`apply` 回包无法提供 `delivery_target`。
- **修订方向**：
  - 在 IM `summary(doc)`（及 `im-task-http.ts` `meta`）明确补齐 `conversation_id`（或在 `create`/`apply` 透出 `conversation_id`），使 `create`/`apply`/`get`/`list`/`focus`/`feedback` 全部产出一致的 `delivery_target`；
  - 在 IM 抽取统一存活解析函数（如 `liveThreadRoot(doc)`，复用 `threadRootOrFail` 语义，失效返回 `null`），供 `summary`/`get`/`projectNodeCard`/`feedback`/`executionSnapshot` 以及 `persistNotices`/`pauseExecution`/`freezeAgent` 共同使用（并对 `get(view="all")` 规范化 `thread_root_id: liveRoot`）。

#### `R1-C2` [CRITICAL] PA 网关复合 `target` 拆解与 `task-context` 同步链路存在多处真实代码断裂（误用 `splitThreadTarget`、显式 `thread_root_id` 缺短引用解码、`RelayInput['message']` 无 `thread_root_message_id`、`syncTaskContext` 漏写 `metadata`）
- **位置**：`design.md`（D2、D3、`接口与数据流` §3-§4）、`packages/personal-assistant/src/global-agent.ts:1002, 1269-1286`、`packages/personal-assistant/src/tool-references.ts:44-53, 283-365`、`packages/personal-assistant/src/inbox.ts:19-23, 628-672`、`apps/im-server/src/messaging.ts:908-929, 935-961`、`packages/product-contracts/src/index.ts:44-69`。
- **证据**：
  1. **`splitThreadTarget` 在外部会话上短路失败**：`global-agent.ts:1002` 先通过 `references.arguments()` 将 `f_xxxxxx:r_short` 还原为 `external:<agent>:feishu:...:full_root`；`tool-references.ts:45` 的 `splitThreadTarget` 对所有 `external:` 前缀直接返回 `{ base: raw }`，不拆出 `root`。后续 `store.imConversation()` 查找带 `:full_root` 的 alias 必然失败，导致外部聊天的 `create` 无法走到 IM 的精确拒绝且 `apply`/`delete` 误报 `conversation_required`。全仓 `global-agent.ts:1147,1181,1189,1336` 均使用 `store.toolReferences.splitResolvedTarget(binding.agentId, ...)`；此外还需明确 `global` 模式下若传入 `current` / `current:<root>`（`bound === undefined`），不得将字面量 `'current'` 直接传入 `store.imConversation()`（`store.ts:370` 会原样放行 `'current'`）。
  2. **显式 `thread_root_id` 双入口冲突且漏解码**：`design.md:99` 写"`create` 时将拆出的 `root` 传为 `thread_root_id`（且若显式传入 `thread_root_id` 也透传）"，但 `task-graph-schema.ts:136` 为 `additionalProperties: false`（工具定义并不接受 `thread_root_id`），且 `tool-references.ts:289-291` 未把 `thread_root_id` 列入 `resolveMessageId` 字段表，若显式传短引用会导致 IM 404。应明确工具表面**统一仅用 `target="<chat>:<root>"`**（删去冲突的“显式 `thread_root_id` 透传”），或同步在 Schema 与 `tool-references.ts::arguments` 两端补齐。
  3. **`task-context` 链路类型与字段断裂**：`design.md:101` 指定 `inbox.ts::systemContextEntry` 读取 `input.message.thread_root_message_id`，但 `packages/product-contracts/src/index.ts:53-68` 的 `RelayInput['message']` **不存在该字段**（无法通过 TS 类型检查）；且 `apps/im-server/src/messaging.ts:922` 的 `syncTaskContext` 未将 `m.thread_root_message_id` 写入 `input.metadata`（而 `enqueueRelays` L952 写入 `metadata.thread_root_message_id`、`inbox.ts:20` `inputTarget` 也读 `input.metadata.thread_root_message_id`）。
  4. **`enqueueRelays` L953 副作用未处理**：`messaging.ts:953` 对任意 `m.thread_root_message_id && c.type==='group'` 无条件附加 `addressed_to_agent: true`；当 D2 放行群内未关注 Thread 的 `attention_actor_ids` Agent 接收 `task_graph` 系统通知时，应排除 `task_graph` 系统通知避免错误置位 `addressed_to_agent: true`。
- **未修后果**：飞书/微信外部聊天 `task_graph` 调用异常、`inbox.ts` TS 编译失败、离线经 `task.context.sync` 追平的任务上下文丢失 Thread 与 `delivery_target`。
- **修订方向**：
  - `global-agent.ts` 改用 `splitResolvedTarget` 并明确处理 `base === 'current'`（仅 `single_thread` 映射到 `bound`，`global` 判无效）；统一工具层只经 `target` 传 Thread（且 `apply`/`delete` 绝不附加 `thread_root_id`）。
  - `apps/im-server/src/messaging.ts::syncTaskContext` 在 `m.thread_root_message_id` 存在时写入 `metadata.thread_root_message_id`（并按需在 `RelayInput['message']` 声明可选 `thread_root_message_id?: string`），`inbox.ts::systemContextEntry` 统一从 `input.metadata.thread_root_message_id ?? input.message.thread_root_message_id` 读取并输出短引用 `thread_root_message_id` 与 `delivery_target`。
  - `messaging.ts:953` 仅对非 `task_graph` 系统消息附加 `addressed_to_agent: true`。

#### `R1-C3` [CRITICAL] `task-execution` 唤醒载荷漏透出 `delivery_target`、长/短 `conversation_id` 混用，且 `SingleThread` 唤醒仍落回主对话
- **位置**：`design.md`（`接口与数据流` §4、`Agent Context Engineering`）、`packages/personal-assistant/src/task-execution.ts:48-70`、`packages/dsh-integration/src/task-execution.ts:179-197`、`packages/personal-assistant/src/single-thread.ts:681-705`、`packages/product-contracts/src/runtime-control-rpc.ts:52, 134`。
- **证据**：
  1. `packages/dsh-integration/src/task-execution.ts:183-191` 的 `prompt()` 只显式拷贝了 `graph_id`、`node_id`、`title`、`status`、`root_*`、`parent_path`、`conversation_id`、`relative_url`、`wait`；`design.md` 未说明修改此映射透出 `delivery_target`（以及同步更新 `runtime-control-rpc.ts:52` 的 `task` wire schema），导致 `TaskExecution.snapshot` 产出的 `delivery_target` 在进入模型前即被丢弃。
  2. `packages/personal-assistant/src/task-execution.ts:59` 当前直接输出未压缩的原始 IM `conversation.id`（生产环境为 10 字符 `c_f2mbtxa9`），而 `design.md:102` 用 `toolReferences.targetRef` 产出 8 字符短引用 `delivery_target`（如 `c_680dfd:4f937aab`）。模型在同一条 `task-execution`/`task-reminder` JSON 中会看到两个不同会话 ID，破坏短引用一致性并诱发错误寻址。
  3. `SingleThread` 模式在 `task-execution` / `task-reminder` 唤醒轮中，`single-thread.ts:681-683` 的 `origin.metadata.thread_root_message_id` 为空，模型直接输出的最终正文会发到**主时间线**。`design.md` 未在 `dsh-integration/src/task-execution.ts:182` 为 `SingleThread` 补充“当 `delivery_target` 包含 Thread 时使用 `send_message(target=delivery_target)` 并以 `NO_REPLY` 收尾”的明确契约。
- **未修后果**：`doing` 边沿唤醒与定时复查（`task-reminder`）后，Global 模型拿不到 `delivery_target` 或被长短 ID 混淆，SingleThread 模型稳定把回复发回主对话，无法兑现 `incident.md` 核心修复目标。
- **修订方向**：
  - `packages/personal-assistant/src/task-execution.ts` 同步以 `toolReferences.conversationRef` 投影模型可见会话引用（或在 `TaskResponsibility` 提供短 `conversation_ref` / 保持 `conversation.id` 内部用途并在 `dsh-integration` 统一输出短 `conversation_id` + 短 `delivery_target`），确保两者前缀严格一致；
  - 明确 `packages/dsh-integration/src/task-execution.ts:183-191` 透出 `delivery_target` 并同步 `runtime-control-rpc.ts:52`；
  - 明确 `dsh-integration/src/task-execution.ts:182` 对 `SingleThread` 唤醒的 Thread 交付规则（调用 `send_message(target=delivery_target)` + `NO_REPLY`）。

#### `R1-C4` [CRITICAL] Web 与 iOS 回聊入口遗漏多处实际产品入口，且 iOS 缺 `ThreadView` 草稿存储/退化接口与调用方改造清单
- **位置**：`design.md`（`涉及范围`、D4、`五端对齐矩阵`、M1）、`src/IM/frontend/src/features/tasks/task-focus-desk.tsx:375-383`、`task-detail-drawer.tsx:236-243, 650-657`、`task-graphs-page.tsx:478, 508-519`、`src/IM/ios/NanoIM/Features/Tasks/TasksView.swift:16, 168, 224-225, 627, 866`、`src/IM/ios/NanoIM/Features/Chat/TaskEmbeddedCardsView.swift:51-61`、`ThreadView.swift:84`、`ChatStore.swift:38, 654-666`、`TaskModels.swift:190, 257`。
- **证据**：
  1. **Web 遗漏核心回聊入口**：`task-focus-desk.tsx:375-383`（焦点台「待你拍板」中 `waiting` 任务的「回聊天回复」按钮 `navigate('/chat/:id')`）未列入改造范围；同时 `task-detail-drawer.tsx:236-243`（顶部回聊面包屑）、`task-detail-drawer.tsx:650-657`（无 `last_chat_id` 时的底部回聊 `Link`）与 `task-graphs-page.tsx:478`（全景顶栏所属会话链接）均直接跳 `/chat/:id`，未在设计中明确哪些按 `targetChatId === conversation.id && thread_root_id` 附带 `?thread=`。
  2. **iOS 遗漏两个 `onReference` 强耦合调用方**：`TasksView.swift`（含 L627 焦点台 `waiting` 卡片「回聊天回复」及多处 `onReference` 透传）和 `TaskEmbeddedCardsView.swift`（L51-61 聊天内嵌任务活卡片点开详情的「回聊天讨论并引用」，当前直接写主对话 `chat.setDraft(chatID, ...)` 并 `openURL("/chat/:id")`）均未列入 `design.md` 范围。改动 `TaskGraphView`/`TaskDetailLoader`/`TaskNodeView` 的 `onReference` 签名若不同步这两处将直接 Swift 编译失败。
  3. **iOS `ThreadView` 草稿 seam 未闭合**：`ThreadView.swift:84` 当前是局部 `@State private var draft = ""`，`ChatStore` 中不存在任何 Thread 级草稿字典或预填通道；`design.md:147` 仅写“填入 Thread 草稿”而未给出 `ChatStore` ↔ `ThreadView` 的数据契约（键值、合并既有草稿而不覆盖、发送后清空、以及当本地缓存任务指向已失效 Thread 且 `resolvePendingThreadRoot` 返回 `nil` 时草稿如何安全回退到主时间线草稿）。另 `TaskModels.swift` 的 `TaskSummary` 与 `TaskCardNodeSummary` 均有手写 `init(from:)`，需明确同步解码 `thread_root_id`。
- **未修后果**：Web/iOS 最常用的 `waiting`「回聊天回复」和聊天内嵌任务卡「回聊天讨论并引用」仍落回主对话；iOS 实施时遇签名编译冲突与 `ThreadView` 草稿接口空缺。
- **修订方向**：
  - 将 `task-focus-desk.tsx`（及 `task-detail-drawer.tsx`、`task-graphs-page.tsx` 所有同聊天回聊链接）与 iOS `TasksView.swift`、`TaskEmbeddedCardsView.swift` 纳入改造清单；
  - 明确 iOS `ChatStore` 的 Thread 草稿接口（例如 `threadDrafts: [String: String]` 以 `"\(conversationID):\(rootMessageID)"` 为键、`appendThreadDraft` / `setThreadDraft`，`ThreadView` 双向同步并在发送后清空，以及 `resolvePendingThreadRoot` 返回 `nil` 时将本次待引用文本回退写入主对话草稿），并明确 `TaskGraph` / `TaskSummary` / `TaskCardNodeSummary` 三处解码更新。

---

#### `R1-W1` [WARNING] 两份 delta-spec 的 `MODIFIED Requirements` 均丢弃了 canonical spec 中仍然适用的原有正文与 Scenarios
- **位置**：`docs/changes/bugfix-878-task-thread-affinity/specs/im/task-graphs.md`、`docs/changes/bugfix-878-task-thread-affinity/specs/gateway/task-graphs.md`。
- **证据**：
  - `specs/im/task-graphs.md` 修改了 `任务访问范围由资源空间与固定所属会话决定`（canonical `docs/specs/im/task-graphs.md:61-86` 原有资源空间正文与 4 个 Scenarios）和 `群任务视图记录本群创建及编辑的节点`（canonical L100-122 原有 4 个 Scenarios），但 delta 中全部省略，仅列出新增 Scenarios。
  - `specs/gateway/task-graphs.md` 修改了 `任务工具公布动作与参数契约`（canonical `docs/specs/gateway/task-graphs.md:98-106` 原有 `Agent 获取任务工具定义` Scenario）和 `Task 等待与结果反馈 SHALL 交付到固定所属聊天`（canonical L142-162 原有 4 个 Scenarios），同样省略了全部仍适用的原有 Scenarios。
- **未修后果**：按本仓 delta-spec 规范，`MODIFIED Requirements` 归并时完整替换 canonical 同名 Requirement 块；遗漏原有 Scenarios 会在归并收口时误删既有权限边界、SingleThread 静默/显式交付与停止优先级契约。
- **修订方向**：在两份 delta-spec 的每个 `MODIFIED` Requirement 下完整保留 canonical 中仍适用的正文与 Scenarios，仅对需要更新的条款做就地调整并追加新 Scenarios。

#### `R1-W2` [WARNING] Agent Context 多处辅助提示词与随包 Skill 仍有“固定顶层会话 / 不含 `task_graph`”冲突残留
- **位置**：`design.md`（`Agent Context Engineering`）、`packages/dsh-integration/src/global-mode.ts:147`、`packages/dsh-integration/src/features/task-graphs.ts:32, 49, 53`、`packages/personal-assistant/src/inbox.ts:669`、`packages/personal-assistant/assets/skills/nano-ongoing-work/SKILL.md:52`、`packages/personal-assistant/assets/skills/nano-proactive-care/SKILL.md:51-53`。
- **证据**：
  1. `global-mode.ts:147`（`Threads` 段）列出支持 `<chat_id>:<root_message_id>` 的工具为 `inbox, read_messages, search_messages, threads and send_message`，遗漏了 `task_graph`。
  2. `features/task-graphs.ts:49, 53`（近端高权重 `task-feedback` 延迟注入，含内部子 Agent 向父级汇报分支）与 `inbox.ts:669`（`task-context` 前缀提示）仍只提 `fixed conversation` 而未提 `delivery_target` 与“同聊天内顺应用户当前 Thread/主时间线位置”。
  3. `nano-proactive-care/SKILL.md:51-53`（夜间建卡——正是 `incident.md:24` 生产故障的第一现场）仍指导按 `originating conversation_id` 建卡，未明确“若讨论发生在某 Thread 内，应使用 `<chat_id>:<root_id>` 作为 `target` 建立轻量 Thread 关联”；`nano-ongoing-work/SKILL.md:52` 也需同步为优先投递 `delivery_target`（同聊天顺应用户发言位置）。
- **未修后果**：底层支持了 `thread_root_id`，但模型在夜间开卡时仍可能只传顶层 `conversation_id`，或在 `apply` 触发近端 `task-feedback` 后仍切回主时间线。
- **修订方向**：在 `design.md` 的 `Agent Context Engineering` 段把上述 5 处精确纳入改动清单并统一口径（固定所属会话防跨聊天串台；同聊天内默认用 `delivery_target`，用户正在同聊天其他位置讨论则顺应其位置；内部子 Agent 向父级汇报时携带 `delivery_target`）。

#### `R1-W3` [WARNING] `prepareWaits`、`apply`/`delete` 幂等与 PA 共享群审核建卡路径（`personal-actions.ts`）边界未显式收口
- **位置**：`design.md`（D2、`接口与数据流` §3、M1）、`apps/im-server/src/task-graphs.ts:677-680, 801-803`、`apps/im-server/src/personal-actions.ts:241-251`。
- **证据**：
  1. `task-graphs.ts:677-680` 的 `prepareWaits` 在 `create` 带 `wait.schedule_id` 时预先调用 `initialTaskGraph` + `validateDocument`；若 `validateDocument` 校验 `doc.thread_root_id` 类型，需确保 `prepareWaits` 的预览草稿与正式事务一致（`thread_root_id: args.thread_root_id ?? null`），避免预览阶段误报。
  2. `apps/im-server/src/personal-actions.ts:241-251` 承载 PA 在**共享群**创建任务的审核准备与 `executeDelegated` 委托提交；`design.md` 与 M1 测试范围均未覆盖“PA 在共享群 Thread 内建卡经 `pa.action.prepare` → `executeDelegated` 透传并校验 `thread_root_id`”这一真实产品路径。
- **未修后果**：带 `wait.schedule_id` 创建关联 Thread 任务或 PA 在共享群 Thread 建卡时可能出现预览/提交不一致或遗漏验证。
- **修订方向**：在 `design.md` §3 补充 `prepareWaits` 与 `personal-actions.ts` → `executeDelegated` 透传校验说明，并在 M1 `[worker]` 退出标准增加对应单测覆盖。

---

### Recommendations

- **`R1-R1`（受控出站 Context 验证）**：在 `design.md`「本次审查安排」的 `agent-context-review` 证据方法中，建议明确检查实际组装后的模型输入快照（`system prompt` + `task_graph` 工具结果 + `task-feedback` + `task-context` + `task-execution`/`task-reminder`），核实 `conversation_id` 与 `delivery_target` 均为 `<= 8` 字符短引用且前缀一致，而非只看单点单元测试通过数。
- **`R1-R2`（`threadSummary` 对系统通知的展示预期）**：`apps/im-server/src/message-records.ts:285-315` 的 `threadSummary` 目前仅过滤 `thread_unfollowed`，未过滤 `task_graph` 系统通知。若对一条尚无回复的主时间线消息在夜间关联建卡，该消息在主时间线上会出现「1 条回复」及系统通知预览。建议在 `design.md` 中明确该行为是否为期望（便于用户从主时间线发现已挂卡的 Thread）或需区分展示，避免实施与前端验收预期不一致。
- **`R1-R3`（外部聊天负向回归）**：建议在 M1 `[worker]` 退出标准中显式列出外部会话（飞书/微信）传入 `<external_chat>:<root>` 时的负向单测（`create` 清晰拒绝、`apply`/`delete` 正常定位所属外部影子会话或按契约拒绝），锁定 `splitResolvedTarget` 接线。


### Author Resolutions (Round 1)

- **`R1-C1` [accepted]**：已核实 `apps/im-server/src/task-graphs.ts:476-499` 的 `summary(doc)` 确实不含 `conversation_id`，且若读/回包层不过滤已失效 `thread_root_id`，Web `ThreadColumn` 404 锁死、iOS 丢草稿、Agent `send_message` 404 均会触发。已在 `design.md` D2、`接口与数据流` §1-§2 及 M1 退出标准补齐：`summary(doc)` 与 `im-task-http.ts` `meta` 增加 `conversation_id` 与存活 `thread_root_id`，并在 IM 抽取统一 `liveThreadRoot(doc)` 覆盖写通知与全部读/回包/反馈/执行快照路径。
- **`R1-C2` [accepted]**：已核实 `global-agent.ts:1002` 先还原外部 target 为 `external:...`（`splitThreadTarget` 短路）、`task-graph-schema.ts:136` 为 `additionalProperties: false`、`RelayInput['message']` 无 `thread_root_message_id`、`syncTaskContext` 漏写 `metadata` 且 `messaging.ts:953` 对群内 Thread 消息无条件置 `addressed_to_agent: true`。已在 `design.md` D2/D3、`接口与数据流` §1-§3 全面修正：改用 `splitResolvedTarget` 且禁止 `global` 透传字面量 `current`；统一仅经 `target` 传 Thread；`syncTaskContext` 补写 `metadata.thread_root_message_id` 并同步 `RelayInput` 可选类型；`enqueueRelays` L953 排除 `task_graph` 系统消息。
- **`R1-C3` [accepted]**：已核实 `packages/dsh-integration/src/task-execution.ts:183-191` 未透出 `delivery_target`、`runtime-control-rpc.ts:52` 缺对应字段、`packages/personal-assistant/src/task-execution.ts:59` 混用原始长 ID 与短引用、且 `SingleThread` 唤醒默认落回主时间线。已在 `design.md` D3、`接口与数据流` §1,§3,§4 及 `Agent Context Engineering` 修正：同步更新 `TaskResponsibility` 与 `runtime-control-rpc.ts:52`，统一输出前缀一致的短引用 `conversation_ref` / `conversation_id` + `delivery_target`，并为 `SingleThread` 唤醒补充 `send_message(target=delivery_target)` + `NO_REPLY` 指引。
- **`R1-C4` [accepted]**：已核实 Web `task-focus-desk.tsx:375-383` 及多处回聊链接、iOS `TasksView.swift` 与 `TaskEmbeddedCardsView.swift` 强耦合调用方、`TaskModels.swift` 手写 `init(from:)` 以及 `ThreadView.swift:84` 缺 `ChatStore` 草稿接口。已在 `design.md` `涉及范围`、D4、`接口与数据流` §5、`五端对齐矩阵` 与 M1 退出标准补全全部入口清单与 iOS `ChatStore.threadDrafts` + `PendingThreadTarget.fallbackDraft` 退化契约。
- **`R1-W1` [accepted]**：已核实两份 delta-spec 的 `MODIFIED Requirements` 遗漏了 canonical spec 仍适用的原文与 Scenarios。已按 `docs/specs/im/task-graphs.md` 与 `docs/specs/gateway/task-graphs.md` 原文完整补回所有仍适用正文与 Scenarios，仅就地增修本次增量。
- **`R1-W2` [accepted]**：已核实 `global-mode.ts:147`、`features/task-graphs.ts:49,53`、`inbox.ts:669`、`nano-ongoing-work/SKILL.md:52` 与 `nano-proactive-care/SKILL.md:51-53` 存在残留口径冲突。已全部纳入 `design.md` `接口与数据流` §3-§4 与 `Agent Context Engineering` 改动清单。
- **`R1-W3` [accepted]**：已核实 `task-graphs.ts:677-680` `prepareWaits` 预览路径与 `personal-actions.ts:241-251` PA 共享群审核建卡路径。已在 `design.md` D2、`接口与数据流` §2 与 M1 `[worker]` 退出标准显式收口并纳入单测覆盖。
- **`R1-R1` / `R1-R2` / `R1-R3` [accepted]**：已将受控出站 Context 快照核验并入「本次审查安排」、在 `可复用能力` 中明确 `threadSummary` 对系统通知计数为期望行为、并在 M1 `[worker]` 退出标准中纳入外部聊天 `<external_chat>:<root>` 负向单测。


---

## Round 2

### Metadata
- **reviewer**: Independent Design Reviewer (`change-design-reviewer`, subagent `63489dc0-b441-4b03-8f7a-7fcd9683b23a`)
- **target**: `bugfix-878-task-thread-affinity` @ frozen commit `11d5e923b`（基于 R1 `2cb16fbf6`，`/Users/czj/Repos/nano-multiagent/.worktrees/bugfix-878-task-thread-affinity`）
- **review_mode**: `delta`
- **mode_reason**: 本轮修订属于围绕 R1 7 项问题（4C/3W）的有界设计与契约增量（补齐 `im-task-http.ts` `meta`、`TaskResponsibility`/`runtime-control-rpc.ts`、`liveThreadRoot` 全路径收口、`splitResolvedTarget`、Web/iOS 全入口与 `ChatStore.threadDrafts`、delta-spec 原文回补与 M1 退出标准），核心需求（`incident.md`）与 `D1` 正交存储边界未变化，因此采用 `delta` 模式逐项核实闭环并审查新增设计波及面，未变化基线引用 Round 1 证据。
- **started_at**: `2026-12-05T17:07:39Z`
- **completed_at**: `2026-12-05T17:08:46Z`
- **duration**: `1m07s`

### Verdict
- **Status**: `Approved`
- **Issue Counts**: `0 CRITICAL` / `0 WARNING` / `1 Recommendation`

---

### Coverage 与证据

- **未受影响基线（`retained_from: Round 1`）**：`incident.md` 原始需求与 5 个 Scenario、`D1` 正交存储边界（`document_json.thread_root_id` 不改变 `task_graphs.conversation_id` 外键/权限/列表聚合）、`message-records.ts:417-460` / `threads.ts:27` / `notification-projector.ts:403-409` 系统通知免未读/免弹窗复用、无原型边界与无一次性部署迁移判断，均自 Round 1 保持有效且无新增变更。
- **本轮增量核验（`2cb16fbf6..11d5e923b`）**：
  - 核对 `im-task-http.ts` `meta` 新增 `conversation_id: text.optional()` 与 `thread_root_id: nullableText.optional()`：均与既有非严格 Zod schema（`card`/`goal`/`graph`/`scoped`/`created`/`changed`）及 Swift `Codable` 兼容，无字段冲突；`liveThreadRoot(doc)` 覆盖 IM 全部写通知、读接口、`feedback` 与 `executionSnapshot`，闭合失效 Thread 退化路径。
  - 核对 `packages/product-contracts/src/runtime-control-rpc.ts:52`（`conversation_ref: id.optional()`、`thread_root_id: id.nullish()`、`delivery_target: text.optional()`）及 `packages/dsh-integration/src/task-execution.ts:28`（`taskVersion` 稳定性）与 `prompt()` 映射：长/短 ID 混用消除，`SingleThread` 唤醒显式投递 Thread + `NO_REPLY` 与 `docs/specs/gateway/task-graphs.md` 既有协议一致。
  - 核对 `ChatStore.swift:20-23` 的 `PendingThreadTarget` 结构体定义：扩展可选 `fallbackDraft: String? = nil` 与现有 `.init(conversationID:rootMessageID:)` 调用点完全源码兼容，且 `TasksView.swift`、`TaskEmbeddedCardsView.swift` 与 Web `task-focus-desk.tsx` 均已纳入改造与测试清单。
  - 逐条对照 `docs/specs/im/task-graphs.md` 与 `docs/specs/gateway/task-graphs.md` 核验两份 delta-spec：原有正文与全部仍适用 Scenarios 已完整保留，新增/细化条款准确锚定可观察产品行为，无误伤等价实现风险。
  - 独立复跑校验命令：`python3 scripts/docs_check.py`（247 maintained Markdown sources, 75 required routes）、`python3 scripts/check_platform_parity.py --base-ref origin/develop`（6 changed files）与 `git diff --check 2cb16fbf6..11d5e923b` 均通过。

---

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核验证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `[accepted]` `summary(doc)` 与 `im-task-http.ts` `meta` 补齐 `conversation_id` 与存活 `thread_root_id`，IM 统一通过 `liveThreadRoot(doc)` 覆盖写通知与全部读/回包/反馈/执行快照路径。 | `design.md` D2（L64-68）、`接口与数据流` §1-§2（L92, L98-102）、时序图（L132-138）、M1 `[worker]` 退出标准（L213）；与 `im-task-http.ts` 兼容无冲突。 | `closed` |
| `R1-C2` | `[accepted]` `global-agent.ts` 改用 `splitResolvedTarget` 且禁止 `global` 透传 `current`；统一仅经 `target` 传 Thread；`syncTaskContext` 补写 `metadata.thread_root_message_id` 并同步 `RelayInput` 类型；`enqueueRelays` L953 排除 `task_graph` 系统消息。 | `design.md` D2（L71）、D3（L76）、`接口与数据流` §1-§3（L95, L103-108），与 `global-agent.ts`、`messaging.ts:922,953`、`index.ts:53-68` 完全对齐。 | `closed` |
| `R1-C3` | `[accepted]` 同步扩展 `TaskResponsibility` 与 `runtime-control-rpc.ts:52`；`TaskExecution.snapshot` 输出短引用 `conversation_ref`/`thread_root_id`/`delivery_target`；`dsh-integration/src/task-execution.ts` 透出统一短引用并为 `SingleThread` 补齐 `send_message(target=delivery_target)` + `NO_REPLY` 引导。 | `design.md` D3（L76）、`接口与数据流` §1,§3,§4（L93-94, L109, L111）、`Agent Context Engineering`（L157），与 `runtime-control-rpc.ts:52`、`single-thread.ts:681-705` 闭合。 | `closed` |
| `R1-C4` | `[accepted]` 补全 Web `task-focus-desk.tsx`、`task-detail-drawer.tsx`、`task-graphs-page.tsx` 与 iOS `TasksView.swift`、`TaskEmbeddedCardsView.swift`、三处 `TaskModels.swift` 解码及 `ChatStore.threadDrafts` + `PendingThreadTarget.fallbackDraft` 契约。 | `design.md` `涉及范围`（L16-17）、D4（L81-85）、`接口与数据流` §5（L115-116）、`五端对齐矩阵`（L168, L171）、M1（L213）；核验 `ChatStore.swift:20-23` 源码兼容。 | `closed` |
| `R1-W1` | `[accepted]` 两份 delta-spec 完整补回 canonical 原文与仍适用的全部 Scenarios。 | 逐段比对 `specs/im/task-graphs.md`（L8-83）与 `specs/gateway/task-graphs.md`（L8-63）对照 canonical 规范，所有原有正文及 Scenarios（IM 4+4 条、Gateway 1+4 条）完整保留且新增条款准确。 | `closed` |
| `R1-W2` | `[accepted]` 将 `global-mode.ts:147`、`features/task-graphs.ts:32,49,53`（含内部子 Agent 分支）、`inbox.ts:669`、`nano-ongoing-work/SKILL.md:52` 与 `nano-proactive-care/SKILL.md:51-53` 全部纳入改动清单。 | `design.md` `接口与数据流` §3-§4（L108, L112-113）与 `Agent Context Engineering`（L147-162）口径统一无残留冲突。 | `closed` |
| `R1-W3` | `[accepted]` 明确 `prepareWaits` 预览一致与 `personal-actions.ts` → `executeDelegated` 透传校验并纳入 M1 单测。 | `design.md` D2（L66, L72）、`接口与数据流` §2（L99）、`本次审查安排`（L178）、M1（L213）。 | `closed` |

---

### Issues
无（`0 CRITICAL` / `0 WARNING`）。

---

### Recommendations
- **`R2-R1`（iOS `threadDrafts` 账号退出与会话撤销清理）**：实施 `ChatStore.threadDrafts` 时，建议在 `ChatStore.swift:559`（切换/退出重置）清空 `threadDrafts = [:]`，并在 `ChatStore.swift:2007`（会话撤销清理）同步移除以 `"\(id):"` 为前缀的条目，保持与主对话 `drafts` 相同的退出隔离边界（`docs/specs/im/ios-client.md:42-46`）。
