# Design Review: bugfix-1014-group-failure-notice-spam

## Round 1

- **Reviewer**: independent Gate 2 `change-design-reviewer` (subagent `e16eb05f-7748-4060-88aa-3136259db5d0`)
- **Target**: `docs/changes/bugfix-1014-group-failure-notice-spam/` (`fc0f70636bbe1c9408baaf6416a38114a397e208`)
- **review_mode**: `full`
- **mode_reason**: Gate 2 首轮独立设计审查，覆盖现状断言、架构与关键决策、数据库在线升级、规则 1–4 边界、跨端 `@` 提及选择器、五端对齐矩阵、审查与录屏安排、delta-spec 与 milestone。
- **started_at**: `2026-12-18T14:56:23+09:00`
- **completed_at**: `2026-12-18T15:02:10+09:00`
- **duration**: `5m 47s`

### Verdict

**Issues Found** (`2 CRITICAL` / `3 WARNING` / `3 Recommendations`)

方案整体架构方向正确，核心四条收口规则、全局失败聚合保护、PA `turn_id` 兜底及跨端 `@` 提及选择器复用的模块边界清晰，但存在 2 项阻断级问题（3 份 `MODIFIED` delta-spec 丢失仍适用的既有 canonical Scenario；`schema.sql` 索引定义与 `db.ts` `addColumn` 执行顺序在存量库会引发启动崩溃）以及 3 项需收口的设计边界缺陷（`failure_bounce` 失败在共享上游故障时绕过规则 1/3 产生级联通知、规则 3 跨话题复用既有通知向发信 Agent 错投无关话题上下文、规则 2 原地更新锚点缺少 `retry_count === 0` 守卫与字段覆写契约），需修订后复审。

### Coverage 与证据

#### 1. 现状断言与产品组装入口核验
- **IM 失败回执与健康态（`apps/im-server/src/gateway.ts`, `agent-health.ts`, `schema.sql`, `db.ts`）**：
  - 核实 `gateway.ts:1002-1279`：`node.delivery_receipt` 中 `retryNoticeRow` 分支（`L1038-L1135`）与 `isInterruptedReceipt` 守卫（`L1035-L1037`）位于全局失败建卡分支（`L1136-L1265`）之前；当前确实仅以 `agent_failure_notices.relay_task_id` 查重（`L1166`）。
  - **专项核验 `agent_failure_notices` 主键更新与 `retryFailedProcessing` / 重放幂等**：核实 `schema.sql:1229-1241`（`relay_task_id TEXT PRIMARY KEY`、`UNIQUE(notice_message_id)`）、`gateway.ts:1032`（`relay.status === 'failed'` 幂等早退）、`gateway.ts:1040,1058,1067,1101`（按 `active_retry_relay_id` / `notice_message_id` 操作）及 `messaging.ts:1260-1390`（`retryFailedProcessing` 与 `interruptRetries` 均按 `notice_message_id` 查找，再通过更新后的 `noticeRow.relay_task_id` 读取新锚点中继与 `freshNoticeRow.source_message_id`）。SQLite 允许 `UPDATE agent_failure_notices SET relay_task_id=? WHERE notice_message_id=?`，且旧 `R1` 已在首条事务中将 `relay_tasks.status` 置为 `'failed'`，重放会在 `gateway.ts:1032` 早退；结合 D5 豁免，不会把 `M1` 标红。**但发现 `db.ts:43` 存量升级启动崩溃问题（见 `R1-C2`）及 `retry_count > 0` 竞态与字段更新契约缺口（见 `R1-W3`）。**
  - **专项核验 `agent_failure_bounces` 与 `messaging.ts` / `personal-agent.ts` 交互**：核实 `messaging.ts:1130-1185`（`dispatchMessageRelays`）、`messaging.ts:1238-1252`（`relayEligible`）、`personal-agent.ts:124-135`（`messageAllowed`）、`personal-agent.ts:175-223`（`sourceFacts`）、`personal-agent.ts:374-388`（`admitSource`）与 `schema.sql:637`（`pa_source_events` 触发器已排除 `agent_processing_failed`）。在 `messageAllowed` 与 `sourceFacts` 补入 `EXISTS(SELECT 1 FROM agent_failure_bounces WHERE notice_message_id=? AND notify_agent_id=?)` 可使复用通知的多 Agent 回流兼容 PA 实时与离线重连 `relayEligible`；**但发现跨话题复用通知导致 `threadRelayMetadata` 错投（见 `R1-W2`）及 `failure_bounce` 自身处理失败级联刷屏（见 `R1-W1`）。**
  - **专项核验 `reconcileMessageDeliveryStatus`（`collaboration.ts:205-235`）与 `messaging-model-oracle.ts:180-189`**：当前确实仅以 `EXISTS(SELECT 1 FROM agent_failure_notices ...)` 豁免标红，D5 增加 `agent_profiles.work_mode = 'global'` 豁免并同步预言机完全闭环，且不影响 `single_thread` 语义。
- **PA 运行时（`packages/personal-assistant/src/global-agent.ts`, `inbox.ts`）**：
  - 核实 `global-agent.ts:2282-2325`：`turn/end` 失败时将 `details` 传入 `completedInputs` 与 `settleWake`，增加 `effectiveTurn !== undefined ? String(effectiveTurn) : \`seq:${event.seq}\`` 兜底准确。
  - 核实 `inbox.ts:545-549`：`unconsumedInputsForWake` 当前确无 `ORDER BY i.seq ASC`，补齐排序合理。
- **Web / Desktop 前端（`src/IM/frontend/src/`）**：
  - 核实 `mention-picker.tsx:186-190`（`degraded` 当前仅挂 `.im-agent-lifecycle-badge`）、`chat-workspace-page.tsx:736-791`（`mentionCandidates` 仅查 `publicAgents`，对照 `L841-L860` 的 `headerAgentContext` 确缺 `agentsQuery.data` 回退）、`agent-status-cache.ts:209`（`agent.status_changed` 同步 patch `["chat", "agents"]`）、`features/settings/agents/agent-settings.css:263-264`（`.im-agent-lifecycle-badge` 与 `.warning` 确实仅定义于设置页 CSS，未进入 `styles/global.css`）。
- **iOS 原生客户端（`src/IM/ios/NanoIM/`）**：
  - 核实 `ConversationView.swift:102-109, 1133-1151` 与 `ThreadView.swift:643-650, 840-858`：两者均通过 `contactForMention` 读取 `store.agentContacts` 并仅在 `mentionContact?.displayStatus == .disabled` 时渲染 `CrewdenStatusPill`。
  - 核实 `Features/Me/SettingsPresentation.swift:48-76`（`agentDisplayStatusLabel` / `agentDisplayStatusTone` / `agentDisplayStatusDotColor`）与 `UI/CrewdenFormKit.swift:208-227`（`CrewdenStatusPill`）及 `ChatStore.swift:2055-2067`（`applyAgentStatusEvent`）全部就绪，可直接复用。

#### 2. 架构与模块职责判断
- **职责归属与依赖方向**：将四条失败通知收口规则集中在 IM 服务端（`agent-health.ts` 承载纯判定辅助 + `gateway.ts` 事务落库），PA 仅保证回执 `turn_id` 完整性而不私自吞掉回执，职责划分与既有包边界（`AGENTS.md`）完全一致，不破坏 `relay_tasks` 状态机，也不引入新表或新协议字段。
- **既有能力复用**：复用 `agent_health.health_epoch`、`agent_failure_bounces`、`metadata.addressed_to_agent`、`agent-presence.ts`、`SettingsPresentation.swift` 与 `CrewdenStatusPill`，无多余抽象或重复机制。

#### 3. 五端对齐矩阵、审查安排、录屏与门禁合规核验
- **五端对齐矩阵与 `scripts/check_platform_parity.py`**：
  - 核实 `scripts/check_platform_parity.py:34-48, 220-232`：`Node (macOS / Windows / Linux)` 的 `PLATFORM_SURFACE_PREFIXES` 严格限定为 `("apps/node/",)`。本次仅改 `packages/personal-assistant/src/` 而未触及 `apps/node/`，因此将 `Node (macOS / Windows / Linux)` 声明为 `shared` 是**唯一合规选项**（若误写为 `native-sync` 会在 Direction 1 报 `[NATIVE_SYNC_MISSING]`）。
  - 实跑 `./scripts/docs-check` 与 `python3 scripts/check_platform_parity.py`（只读），当前均通过。
- **审查安排、原型边界与关键旅程录屏**：
  - 核实 `design.md` `## 本次审查安排`：包含 `change-code-review`、`frontend-experience-review` 与 `product-journey-review`，表头含 `能力与使用阶段`（匹配 `scripts/check_change_unit_archived.py` 的 `CAPABILITY_COL_RE`），证据方法采用真实隔离 worktree IM + Chromium 浏览器实测而非桩/静态读码。
  - 原型边界：D6 复用既有 `agent-presence` 与 `CrewdenStatusPill` 样式/状态语义，无新布局或新交互模式，跳过 HTML 原型符合 `prototype-and-runbook.md` 边界。
  - Agent Context 判定：在修复 `R1-W2`（避免跨话题错投无关 `thread_earlier` 上下文）后，不改变模型工具 schema、Prompt、Inbox 渲染投影、随包内置 Skills 或离线评测接线，不触发 `agent-context-review` 与评测底座同步。
  - 关键旅程录屏：Web 桌面 1440×900 录屏覆盖 `@` 选择器异常态与群聊失败通知收口，落盘至 `~/.cache/nano-evidence/journeys/bugfix-1014-group-failure-notice-spam/`（不入仓），与 `docs/development/journey-recording.md` 相称。

#### 4. Delta-Spec 与 Milestone 核验
- **Delta-Spec**：3 份 delta-spec 虽锚定了正确的 canonical 目标文件与 Requirement 标题，但均在 `## MODIFIED Requirements` 下遗漏了仍适用的既有 canonical Scenario（见 `R1-C1`）。
- **Milestone**：M1 范围、单并行组依赖及 `[reviewer]` / `[worker]` 退出标准整体完整，待上述问题修订后与最终设计对齐即可进入实施。

### Issues

#### `R1-C1` [CRITICAL] 三份 `MODIFIED Requirements` delta-spec 均遗漏仍适用的既有 canonical Scenario（及 Requirement 正文），归并时会抹除长期契约
- **位置**：
  - `docs/changes/bugfix-1014-group-failure-notice-spam/specs/im/gateway-relay.md`（对照 `docs/specs/im/gateway-relay.md` L413–L435）
  - `docs/changes/bugfix-1014-group-failure-notice-spam/specs/im/web-chat-ux.md`（对照 `docs/specs/im/web-chat-ux.md` L1005–L1017）
  - `docs/changes/bugfix-1014-group-failure-notice-spam/specs/im/ios-client.md`（对照 `docs/specs/im/ios-client.md` L12–L41）
- **证据**：
  1. `specs/im/gateway-relay.md` 修改 `全局 Agent 运行健康态与入站处理失败结构化系统提示及重试`，但删去了原 canonical spec 中仍适用的全部 3 条 Scenario：`全局 Agent 处理失败生成持久系统提示且不倒退标红原消息`（含 Owner 可见模型/详情/`can_retry` 与非 Owner 脱敏剥离）、`管理者幂等重试失败的入站处理并在成功后原地收敛`（含非管理者 403、`retrying → recovered`）及 `外部 CLI 主 Agent（含 Global、PA 与外部 CLI SingleThread）未登录或订阅限流上报专属分类并支持恢复收敛`。
  2. `specs/im/web-chat-ux.md` 修改 `群聊 @ 候选列表展示可读身份而非内部 ID`，但删去了原 canonical spec 中仍适用的第 2 条 Scenario `按显示名子串、用户名或 Agent 标识检索并支持键盘与 IME 操作`。
  3. `specs/im/ios-client.md` 修改 `iOS 独立客户端保持 IM 业务与权限契约`，但删去了原 Requirement 正文段（L13）、其余 4 条同级 Scenario（`使用原生业务入口`、`查看群聊与自己的空间`、`输入与辅助访问`、`大目录首屏与联系人选择`）以及 `聊天输入和身份延续 Web 体验` 中原有的 `@`/`/` 触发、任务链接行内标签与头像/双头像等全部仍适用条款。
- **未修后果**：按 `MODIFIED Requirements` 整块替换归并语义，收尾归档将直接覆盖并丢失上述长期契约条款，导致 Gate 4 delta-spec 对账失败或规范静默回退。
- **修订要求**：在三份 delta-spec 的 `MODIFIED Requirements` 下完整保留各自原 Requirement 正文及全部仍适用的既有 Scenario（可在原 Scenario 内增补新条款或并列新增 Scenario），仅改写本次实际变化的约束。

#### `R1-C2` [CRITICAL] `agent_failure_notices` 新增索引放进 `schema.sql` 与 `db.ts` 执行顺序冲突，将导致所有存量 IM 数据库启动崩溃
- **位置**：
  - `design.md` §接口与数据流 → 数据模型增量（L116–L131）及 §一次性部署迁移（L237）
  - 对照 `apps/im-server/src/db.ts` L39–L58、L174–L179 及 `apps/im-server/src/schema.sql` L568、L1229–L1242
- **证据**：
  1. `db.ts:43` 在 `openDatabase` 启动时先执行 `db.exec(readFileSync("./schema.sql"))`，随后才在 L45–L57 与 `migrate(...)` 中执行常规 `addColumn` + `CREATE INDEX`。
  2. 对于已存在 `agent_failure_notices` 表的存量生产 SQLite 库，`schema.sql` 中的 `CREATE TABLE IF NOT EXISTS agent_failure_notices (...)` 是空操作，不会补齐 `thread_root_id`、`turn_id`、`health_epoch` 三列；若按 `design.md` L116–L130 将 `agent_failure_notices_turn` 与 `agent_failure_notices_epoch` 两个 `CREATE [UNIQUE] INDEX IF NOT EXISTS` 直接写入 `schema.sql`，而未在 `db.exec(schema.sql)` **之前**对存量表执行 `addColumn`，SQLite 会在 `db.ts:43` 直接抛出 `SqliteError: no such column: thread_root_id` 导致服务启动失败。
  3. 仓内既有代码对此有明确先例：`messages_thread_root`（`db.ts:56`）与 `users_email_unique`（`db.ts:178`，注释明确写明 `Index depends on the new email column, so it must run after ALTER TABLE on existing DBs`）均**只放在 `db.ts` 的 `addColumn` 之后**而不写入 `schema.sql`；而 `pa_source_events_dedupe` 因留在 `schema.sql:568`，不得不在 `db.ts:39-41` 先行 `if (tables.has("pa_source_events")) addColumn(...)`。
- **未修后果**：所有升级自旧版 `im.db` 的生产节点和本地持久库在 `openDatabase()` 启动瞬间崩溃，破坏“零破坏在线平滑升级”约束。
- **修订要求**：在 `design.md` 明确规定采用仓内标准二选一（推荐方案 A：新列定义在 `schema.sql` 的 `CREATE TABLE` 中，`addColumn` 与两条 `CREATE [UNIQUE] INDEX IF NOT EXISTS` **仅放在 `db.ts` 中 `db.exec(schema.sql)` 之后**，匹配 `messages_thread_root` 与 `users_email_unique`；或方案 B：若索引保留在 `schema.sql`，须在 `db.ts:43` 之前以 `if (tables.has("agent_failure_notices"))` 预执行 3 次 `addColumn`），并在 M1 单测中明确验证“预建旧版 `agent_failure_notices` 表结构 → 调用 `openDatabase()`”真实升级路径。

#### `R1-W1` [WARNING] `failure_bounce` 失败回执在共享模型故障场景下绕过规则 1/3，且 `shouldAdvanceCoalescedAnchor` 将 `sender_type = 'system'` 误判为真人
- **位置**：
  - `design.md` D2（L86）、`isRelayAddressedToAgent`（L170–L173）、`shouldAdvanceCoalescedAnchor`（L174–L178）及 `specs/im/gateway-relay.md` L9（`非失败防环回流`）
  - 对照 `apps/im-server/src/messaging.ts` L1165–L1176、`apps/im-server/src/gateway.ts` L1168–L1204
- **证据**：
  1. 当 Agent B 处理 Agent A 的消息失败时，IM 落库一条 `sender_type = 'system'`、`sender_user_id = agent:B` 的通知消息 `N1`，并向 Agent A 下发 `metadata: { addressed_to_agent: true, failure_bounce: true }` 的防环回流中继（`messaging.ts:1176`）。
  2. 在真实多 Agent 群聊共享同一不可用模型/供应商的 503 故障中，Agent A 处理 `N1` 的 `failure-bounce` 中继时同样失败并上报 `node.delivery_receipt(failed)`。
  3. 按现行 `design.md`：`meta.addressed_to_agent === true` 且规则 1 显式放行 `failure_bounce`；同时 `N1.sender_type` 为 `'system'` 而非 `'agent'`，而 `N1.sender_user_id` 为 `agent:B`。这将造成双重错误：
     - `shouldAdvanceCoalescedAnchor` 以 `sender_type !== 'agent'` 判定真人，会把 `sender_type = 'system'` 的内部回流消息误判为真人消息；
     - 若规则 3 以 `sender_type === 'agent'` 判定 Agent 发起消息，`failure-bounce` 会绕过规则 3 封顶并在群内为“处理失败通知本身失败”再刷出一条公开失败卡片，且 `gateway.ts:1176` 经 `senderUsername = 'agent:B'` 解析出 `notifyAgentId = 'B'`，还会向本就故障的 Agent B 反向触发一次回流。
- **未修后果**：在团队级上游 503 故障（多 Agent 共用模型）时，一次跨 Agent 发言会经 `failure-bounce` 连锁引爆多余公开失败卡片与反向回流，削弱本 unit 的防刷屏治理目标。
- **修订要求**：
  1. 规则 1（`isRelayAddressedToAgent` 及 `specs/im/gateway-relay.md`）明确将 `meta.failure_bounce === true`（以及 `sourceMsg.sender_type === 'system' && sysNotice?.kind === 'agent_processing_failed'`）纳入静默排除：其失败仍推进 `agent_health = degraded` 与中继终态，但绝不生成新的公开失败通知或反向回流；
  2. `shouldAdvanceCoalescedAnchor` 将真人判定收紧为 `sender_type === 'user'`（而非 `!== 'agent'`），并明确规则 3 对 Agent 发起与系统消息的判定口径（如 `sender_type === 'agent'`，同时排除 `failure_bounce`）。

#### `R1-W2` [WARNING] 规则 3 跨话题复用既有 `agent_failure_notices` 通知时，向新发信 Agent 错投原通知所在话题的 `threadRelayMetadata` 与他人 `source_message_id`
- **位置**：
  - `design.md` D4（L96）、时序图（L154–L165）及 `dispatchMessageRelays` 契约（L182–L184）
  - 对照 `apps/im-server/src/messaging.ts` L1165–L1183、`apps/im-server/src/threads.ts` L209–L239
- **证据**：
  1. 规则 2 按 `(conversation_id, thread_root_id, failed_agent_id, health_epoch, turn_id)` 区分主时间线与群话题；规则 3 则按整个会话维度 `(conversation_id, failed_agent_id, health_epoch)` 封顶，并在复用既有通知 `N1` 时直接调用 `dispatchMessageRelays(N1, { agents: [agentC], keyPrefix: 'failure-bounce', failureBounceTargetAgentId: 'agentC' })`。
  2. 若 `N1` 产生于群聊 G 的某个子话题 `T1`（`N1.thread_root_id = T1`），随后同一 `health_epoch` 内另一 Agent C 在群聊主时间线（或另一话题 `T2`）发消息 `M2` 寻址 B 并失败：`dispatchMessageRelays(N1, ...)` 会在 `messaging.ts:1175` 对 `N1.id` 调用 `threadRelayMetadata(this.db, N1.id, 'agentC')`，将话题 `T1` 的 `thread_root_message_id`、`thread_root_excerpt` 与最多 10 条 `thread_earlier` 注入给并未在 `T1` 中发言的 Agent C，并把该回流路由到 Agent C Inbox 的 `conversation:G#thread:T1` 作用域，且 `projectFailureNoticeForPeerAgent` 仍携带 `N1` 原先的 `source_message_id = M1` 而非 `M2`。
- **未修后果**：Agent C 收到落在错误话题且混入无关话题历史（`T1`）的防环回流，既偏离其实际发言上下文，又可能诱导 Agent C 在错误话题回复。
- **修订要求**：为 `dispatchMessageRelays` 的复用通知回流补充 `bounceSourceMessageId?: string`（或按当前失败 `sourceMsg` 计算话题路由与脱敏载荷）：当复用既有 `N1` 向 Agent C 下发 `failure-bounce` 时，不修改 `N1` 的落库数据，但在发往 Agent C 的中继载荷中以本次失败的 `sourceMsg` 决定 `threadRelayMetadata`（主时间线则为空，话题 `T2` 则为 `T2`）及 `system_notice.source_message_id`（指向 `sourceMsg.id`），保证回流精确落在 Agent C 实际发言的作用域内。

#### `R1-W3` [WARNING] 规则 2 原地推进锚点缺少 `retry_count === 0` 守卫与 `system_notice_json` 字段更新契约
- **位置**：
  - `design.md` D3（L90–L93）、时序图（L151）、风险 2（L229–L230）
  - 对照 `apps/im-server/src/gateway.ts` L1090–L1103、L1181–L1195 及 `apps/im-server/src/messaging.ts` L1318–L1365
- **证据**：
  1. `design.md` 仅要求原地推进锚点满足 `retry_state === 'failed' && active_retry_relay_id IS NULL`。若管理员在同轮首条回执 `R1` 落盘后点击重试，且该重试本身也失败并收敛回 `retry_state === 'failed'`、`active_retry_relay_id = NULL`（此时 `retry_count >= 1`），随后原轮次迟到的第二条回执 `R2` 才到达：仅凭上述条件仍会通过，从而在管理员已重试过 `M1` 后静默篡改该卡的 `relay_task_id` 与 `source_message_id` 为 `M2`（甚至若重建 `noticePayload` 时不保留 `retry_count`，还会造成 `messages.system_notice_json.retry_count` 与 `agent_failure_notices.retry_count` 失配）。
  2. `design.md` 未明确列出原地推进锚点时 `messages.system_notice_json` 与 `messages.content` 哪些字段更新（`source_message_id`、`relay_task_id`、`notify_agent_id`、`failure_category` / `failed_model` / `detail` / `failed_at`）、哪些字段保持不变（`kind`、`agent_id`、`retry_state`、`retry_count`）。
- **未修后果**：延迟回执可能覆盖已经历过重试的通知锚点，或引起 `system_notice_json` 局部字段漂移/被覆盖。
- **修订要求**：在 D3 及接口契约中将原地推进锚点的前置守卫收紧为 `retry_state === 'failed' && active_retry_relay_id IS NULL && Number(existingNoticeRow.retry_count ?? 0) === 0`，并显式写清 `agent_failure_notices` 更新列（`relay_task_id`、`source_message_id`、`updated_at`）与 `messages.system_notice_json` 的精确 merge 字段集合（保持 `retry_state`/`retry_count` 不变，更新 `source_message_id`/`relay_task_id`/`notify_agent_id` 等）。

### Recommendations

- **`R1-R1`**：`personal-agent.ts` 的 `messageAllowed` 与 `sourceFacts` 将按 `(notice_message_id, notify_agent_id)` 查询 `agent_failure_bounces`，而该表当前主键为 `(conversation_id, failed_agent_id, notify_agent_id, health_epoch)`；可在 `db.ts` 顺手补一条轻量非唯一索引 `CREATE INDEX IF NOT EXISTS agent_failure_bounces_notice ON agent_failure_bounces(notice_message_id, notify_agent_id)`，避免表增长后全表扫描。
- **`R1-R2`**：`src/IM/frontend/src/features/chat/chat-workspace-page.tsx:791` 的 `mentionCandidates` `useMemo` 依赖数组当前不含 `agentsQuery.data`；在 D6 补入 `agentsQuery.data` 回退时同步将其加入依赖数组，确保 `agent.status_changed` 更新 `["chat", "agents"]` 缓存后立即重算候选态。
- **`R1-R3`**：`design.md` 中可注明 iOS `SettingsPresentation.swift` 的准确路径为 `src/IM/ios/NanoIM/Features/Me/SettingsPresentation.swift`（`CrewdenStatusPill` 位于 `src/IM/ios/NanoIM/UI/CrewdenFormKit.swift`）；同时将 `.im-agent-lifecycle-badge.warning` 提升到 `src/IM/frontend/src/styles/global.css` 时，留意深色模式下原 `agent-settings.css:264` 的硬编码 `#8c5b16` / `#fff5df` 对比度，确保浅/深色主题均清晰可读。


## Author Resolutions (Round 1)

| ID | 处置 | 修订位置与说明 |
|---|---|---|
| `R1-C1` | Fixed | 全面补齐三份 `MODIFIED Requirements` delta-spec 仍适用的既有 canonical Requirement 正文与全部 Scenario：`specs/im/gateway-relay.md` 保留原 3 条 Scenario 并补齐新 4 条规则 Scenario；`specs/im/web-chat-ux.md` 保留原 `按显示名子串、用户名或 Agent 标识检索并支持键盘与 IME 操作`；`specs/im/ios-client.md` 保留原 Requirement 正文与全部 5 条同级 Scenario 及 `聊天输入和身份延续 Web 体验` 原有条款。 |
| `R1-C2` | Fixed | `design.md` §接口与数据流 → 数据模型增量、§一次性部署迁移与 M1 `[worker]` 明确采用方案 A：新列定义在 `schema.sql` 的 `CREATE TABLE` 中，但 `agent_failure_notices_turn`、`agent_failure_notices_epoch` 与 `agent_failure_bounces_notice` 仅置于 `db.ts` 的 `db.exec(schema.sql)` 与 `addColumn` 之后执行，并在 M1 补齐“预建旧版 `agent_failure_notices` 表 → `openDatabase()`”真实存量升级单测。 |
| `R1-W1` | Fixed | `design.md`（D2、流程图、时序图、`isRelayAddressedToAgent`、`shouldAdvanceCoalescedAnchor`、M1）、`incident.md` 与 `specs/im/gateway-relay.md` 明确将 `meta.failure_bounce === true` 及 `system_notice.kind === 'agent_processing_failed'` 纳入规则 1 静默排除（仍更新健康态与中继终态，绝不产生级联通知或反向回流）；`shouldAdvanceCoalescedAnchor` 真人判定收紧为 `sender_type === 'user'`。 |
| `R1-W2` | Fixed | `design.md`（D4、时序图、`dispatchMessageRelays` 契约、M1）、`incident.md` 与 `specs/im/gateway-relay.md` 为 `dispatchMessageRelays` 增加可选 `bounceSourceMessageId` 覆写参数：复用既有通知 `N1` 向新发信 Agent C 回流时，不修改落库 `N1`，但按本次失败的 `sourceMsg` 计算 `threadRelayMetadata`、`thread_root_message_id` 与脱敏 `system_notice.source_message_id`，防止跨话题历史串扰。 |
| `R1-W3` | Fixed | `design.md`（D3、核心辅助契约、风险 2、M1）将规则 2 原地推进锚点守卫收紧为 `retry_state === 'failed' && active_retry_relay_id === null && Number(existingNoticeRow.retry_count ?? 0) === 0`，并显式列出 `agent_failure_notices` 更新列及 `messages.system_notice_json` / `messages.content` 精确合并与保留字段集合。 |
| `R1-R1` | Fixed | 在 `design.md` §数据模型增量补入 `db.ts` 轻量索引 `agent_failure_bounces_notice(notice_message_id, notify_agent_id)`。 |
| `R1-R2` | Fixed | 在 `design.md` D6 与 M1 `[worker]` 明确将 `agentsQuery.data` 加入 `chat-workspace-page.tsx:791` 的 `mentionCandidates` `useMemo` 依赖数组。 |
| `R1-R3` | Fixed | 在 `design.md` 可复用能力、D6 与五端对齐矩阵补齐 iOS 准确路径（`src/IM/ios/NanoIM/Features/Me/SettingsPresentation.swift`、`src/IM/ios/NanoIM/UI/CrewdenFormKit.swift`），并要求 `global.css` 中 `.im-agent-lifecycle-badge.warning` 基于 `--im-warning` / `color-mix` 保证浅/深色主题高对比度可读。 |


## Round 2

- **Reviewer**: independent Gate 2 `change-design-reviewer` (subagent `e16eb05f-7748-4060-88aa-3136259db5d0`)
- **Target**: `docs/changes/bugfix-1014-group-failure-notice-spam/` (`55ab4dd71bead02ab939e68bcf0f98bd077c8763`)
- **review_mode**: `delta`
- **mode_reason**: 针对 Round 1 提出的 2 项 CRITICAL、3 项 WARNING 与 3 项 Recommendations 的有界修订复审（`git diff fc0f70636..55ab4dd71`），验证历史问题闭环与改动波及范围无新增回归；未受影响的现状入口、包边界、`Node` 五端对齐与录屏/审查安排沿用 Round 1 证据。
- **started_at**: `2026-12-18T15:06:33+09:00`
- **completed_at**: `2026-12-18T15:07:30+09:00`
- **duration**: `57s`

### Verdict

**Approved** (`0 CRITICAL` / `0 WARNING` / `0 Recommendations`)

Round 1 全部 5 项阻断问题（`R1-C1`、`R1-C2`、`R1-W1`、`R1-W2`、`R1-W3`）与 3 项建议（`R1-R1`、`R1-R2`、`R1-R3`）均已核实完整闭环，delta-spec 与 `design.md`、`incident.md` 及 M1 退出标准前后一致，无新增阻断项，Gate 2 通过，可进入实施阶段。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | Fixed — 补齐三份 `MODIFIED Requirements` delta-spec 仍适用的 canonical 正文与全部 Scenario | 逐份对照 canonical spec：`specs/im/gateway-relay.md`（L1–L56）完整保留原 3 条 Scenario（含 Owner/非 Owner 投影、`retry-processing` 幂等与 403、外部 CLI 分类与恢复）并补齐 4 条新规则 Scenario；`specs/im/web-chat-ux.md`（L1–L17）完整保留 `按显示名子串、用户名或 Agent 标识检索并支持键盘与 IME 操作`；`specs/im/ios-client.md`（L1–L34）完整保留 Requirement 正文段、其余 4 条同级 Scenario 及 `聊天输入和身份延续 Web 体验` 原有全部条款。 | **closed** |
| `R1-C2` | Fixed — `schema.sql` 仅补新库建表列，全部新增索引置于 `db.ts` `db.exec(schema.sql)` 与 `addColumn` 之后 | 核实 `design.md` L114–L136、L247 与 M1（L265）：明确禁止将依赖新列的索引写入 `schema.sql`，改为在 `db.ts` 顺序执行 `addColumn` 后再创建 `agent_failure_notices_turn`、`agent_failure_notices_epoch` 与 `agent_failure_bounces_notice`（与 `db.ts:56,178` 一致），并要求 M1 补齐预建旧表 → `openDatabase()` 存量升级单测。 | **closed** |
| `R1-W1` | Fixed — 规则 1 静默排除 `failure_bounce` 自身失败，`shouldAdvanceCoalescedAnchor` 真人判定收紧为 `sender_type === 'user'` | 核实 `design.md` D2（L86）、流程图（L62–L63）、时序图（L151）、`isRelayAddressedToAgent`（L173–L177）、`shouldAdvanceCoalescedAnchor`（L178–L182）、M1（L265），以及 `incident.md`（L91–L94）与 `specs/im/gateway-relay.md`（L9、L23–L27）全部同步收口，杜绝共享上游 503 时失败回流引发级联卡片或反向回流。 | **closed** |
| `R1-W2` | Fixed — 为 `dispatchMessageRelays` 增加 `bounceSourceMessageId` 覆写参数 | 核实 `design.md` D4（L96）、时序图（L168）、`dispatchMessageRelays` 契约（L190–L193）、M1（L265），以及 `incident.md`（L120–L122）与 `specs/im/gateway-relay.md`（L11、L37–L38）：复用既有通知 `N1` 向新发信 Agent C 回流时不改写落库 `N1`，按本次失败 `sourceMsg` 计算 `threadRelayMetadata`、`thread_root_message_id` 与脱敏 `system_notice.source_message_id`，无跨话题历史串扰。 | **closed** |
| `R1-W3` | Fixed — 规则 2 原地推进守卫补齐 `retry_count === 0` 与精确字段更新契约 | 核实 `design.md` D3（L91–L92）、流程图（L65）、时序图（L154）、核心辅助契约（L183–L186）、风险 2（L240）、M1（L265）与 `specs/im/gateway-relay.md`（L10、L32）：明确要求 `retry_state === 'failed' && active_retry_relay_id === null && Number(existingNoticeRow.retry_count ?? 0) === 0`，精确界定 `agent_failure_notices` 更新列及 `messages.system_notice_json` / `messages.content` 保留与覆写字段集合（保留既有 `notify_agent_id` 兼容且不泄露给人类视图）。 | **closed** |
| `R1-R1` | Fixed — 补入 `agent_failure_bounces_notice` 索引 | 核实 `design.md` L131–L133、L194，已在 `db.ts` 索引清单中纳入。 | **closed** |
| `R1-R2` | Fixed — `mentionCandidates` `useMemo` 依赖补入 `agentsQuery.data` | 核实 `design.md` D6（L107）与 M1（L265），已明确补齐依赖数组更新要求。 | **closed** |
| `R1-R3` | Fixed — 补齐 iOS 精确路径与深色模式徽标对比度要求 | 核实 `design.md` L46、L107–L108、L213，已注明 `Features/Me/SettingsPresentation.swift`、`UI/CrewdenFormKit.swift`，并明确 `.im-agent-lifecycle-badge.warning` 基于 `--im-warning` / `color-mix` 适配浅/深色主题。 | **closed** |

### Coverage 与证据

- **变更范围核验（`git diff fc0f70636..55ab4dd71`）**：核实全部 6 个变更文件（`design.md`、`incident.md`、`specs/im/gateway-relay.md`、`specs/im/web-chat-ux.md`、`specs/im/ios-client.md`、`design-review.md`），各项修订彼此一致，未引入新包依赖、新线协议变更或新边界矛盾。
- **自动化门禁复验（只读）**：
  - `./scripts/docs-check`：通过（`266 maintained Markdown sources, 77 required routes`）。
  - `python3 scripts/check_platform_parity.py`：通过（`7 changed file(s) verified against origin/develop`）。
- **未受影响项**：`retained_from: Round 1` — 现状组装入口核验、`agent_failure_notices` 主键更新与 `gateway.ts:1032` / `retryFailedProcessing` 幂等闭环、`reconcileMessageDeliveryStatus` 全局豁免、PA `global-agent.ts` & `inbox.ts` 补强、五端对齐矩阵（含 `Node` 为 `shared`）、原型边界及审查/录屏计划未受本轮局部修订负面影响，沿用 Round 1 核验结论。

### Issues

无。

### Recommendations

无。
