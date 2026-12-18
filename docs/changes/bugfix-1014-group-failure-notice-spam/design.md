# bugfix-1014: 群聊模型持续不可用时失败系统通知刷屏治理与 @ 候选异常态提示 — 技术方案

> 对齐: [incident.md](incident.md) v1

## Changelog

## 现状分析

### 涉及范围

- **IM 服务端（`apps/im-server/src/`）**：
  - `schema.sql`、`db.ts`：`agent_failure_notices` 表目前仅含 `relay_task_id` 主键与 `notice_message_id`/`active_retry_relay_id` 索引，缺少 `thread_root_id`、`turn_id` 与 `health_epoch` 列及归并/周期查询索引。
  - `gateway.ts`（`node.delivery_receipt` 第 1002–1279 行）：当前对 `targetAgent.work_mode === 'global'` 且非中断类 `failed` 回执仅按 `relay_task_id` 查重，未执行寻址门禁、未按同轮归并、未对 Agent 发起消息实施每 `health_epoch` 公开通知上限。
  - `agent-health.ts`：持有 `upsertAgentHealth`、`recordBounceIfAllowed`、`projectFailureNoticeForViewer`、`projectFailureNoticeForPeerAgent` 等健康态与失败通知工具函数，适合承载寻址判定与归并辅助纯函数。
  - `collaboration.ts`（`reconcileMessageDeliveryStatus` 第 205–235 行）：当前通过 `EXISTS(SELECT 1 FROM agent_failure_notices ...)` 豁免全局 Agent 失败对原消息 `delivery_status` 的倒退标红。
  - `messaging.ts`（`dispatchMessageRelays` 第 1125–1188 行）与 `personal-agent.ts`（`messageAllowed` 第 124–135 行、`sourceFacts` 第 195–223 行）：控制失败防环回流的目标校验与 PA 准入；当同一 `health_epoch` 内第二个不同 Agent 复用既有通知进行防环回流时，需要按 `agent_failure_bounces` 与显式回流目标兼容放行。
- **PA 运行时（`packages/personal-assistant/src/`）**：
  - `global-agent.ts`（`projectRootPage` 第 2282–2325 行）：`turn/end` 失败时将 `turn_id: String(effectiveTurn)` 写入 `failure` 元数据并批量结算 `completedInputs` 与 `wakeIds`；当极端运行时事件缺少 `effectiveTurn` 时未提供兜底轮次标识。
  - `inbox.ts`（`unconsumedInputsForWake` 第 545–549 行）：查询同批未消费中继时未显式加 `ORDER BY i.seq ASC`。
- **Web / Desktop 前端（`src/IM/frontend/src/`）**：
  - `features/chat/components/mention-picker.tsx`：已渲染头像状态点与非 `online` 文本徽标，但 `degraded` 复用中性灰色 `.im-agent-lifecycle-badge`，未区分暖色警示样式。
  - `features/chat/chat-workspace-page.tsx`（`mentionCandidates` 第 736–791 行）：仅从 `publicAgents` 查找 Agent 联系卡，缺少对 `agentsQuery.data`（己方 Agent 列表）的回退（而同文件 `headerAgentContext` 已具备该回退）。
  - `styles/global.css`：`.im-agent-lifecycle-badge` 及其 `.warning` 变体目前仅存在于设置页 `features/settings/agents/agent-settings.css`，冷启动直达聊天页时可能未加载。
- **iOS 原生客户端（`src/IM/ios/NanoIM/Features/Chat/`）**：
  - `ConversationView.swift`（`completionPanel` 第 1115–1165 行）与 `ThreadView.swift`（`completionPanel` 第 820–870 行）：`@` 提及候选行目前仅在 `mentionContact?.displayStatus == .disabled` 时渲染 `CrewdenStatusPill`，对 `.degraded`（以及 `.offline` / `.stopping`）完全未显示状态胶囊。

### 既有约束

- 严守 [AGENTS.md](../../../../AGENTS.md) 包边界：`apps/im-server`、`packages/personal-assistant`、`src/IM/frontend`、`src/IM/ios` 之间不引入跨包非法导入；不修改 `packages/product-contracts` 破坏性线协议，不新增内核 HTTP 服务。
- 严格遵循用户已确认的产品裁决：
  1. **不做**时间窗口或消息条数冷却抑制，真人显式寻址每轮保留即时失败反馈与单条重试锚点；
  2. **不改**失败系统通知卡片的 Agent 名称展示与脱敏文案；
  3. **不改** `single_thread` 模式 Agent 的失败标红与重试语义；
  4. 全局模式 Agent 任何被抑制或合并的失败中继，均**不得**把发送方原消息 `delivery_status` 倒退标为 `failed`。
- 既有 SQLite 生产库必须零破坏在线平滑升级（仅 `ALTER TABLE ... ADD COLUMN` 与带 `WHERE turn_id IS NOT NULL` 的部分唯一索引，无需一次性停机迁移脚本）。

### 可复用能力

| 既有能力 | 位置 | 处置 | 理由 |
|---|---|---|---|
| `agent_health.health_epoch` 与 `upsertAgentHealth` | `apps/im-server/src/agent-health.ts` | **复用** | 已经在 `healthy ↔ degraded` 跃迁时原子递增 `health_epoch`，并对同 `turn_id` 去重 `consecutive_failures` |
| `agent_failure_bounces` 表与 `recordBounceIfAllowed` | `apps/im-server/src/schema.sql`, `agent-health.ts` | **复用 + 扩展查询** | 已按 `(conversation_id, failed_agent_id, notify_agent_id, health_epoch)` 防风暴；顺便作为 PA 多发信 Agent 复用既有通知回流时的权威准入表 |
| `relay_tasks.payload_json.metadata.addressed_to_agent` | `apps/im-server/src/messaging.ts`, `personal-agent.ts` | **复用** | 投递入队时已完整计算 DM、`@mention`、引用回复、交互回复、群话题与 `failure_bounce` 寻址事实 |
| `agent_failure_notices` 表与 `retryFailedProcessing` | `apps/im-server/src/schema.sql`, `messaging.ts` | **改造（增量列）** | 增加 `thread_root_id`、`turn_id`、`health_epoch` 列与索引，保持 `retry-processing` 按 `notice_message_id` 查找与原地收敛语义不变 |
| Web `agent-presence.ts` + `agent-status-cache.ts` | `src/IM/frontend/src/features/chat/` | **复用** | `resolveContactStatus` / `avatarDotForStatus` / `agentStatusLabel` 与 `agent.status_changed` 实时补丁已完备，只需在 `mention-picker.tsx` 挂载暖色变体并在 `global.css` 确保样式常驻 |
| iOS `SettingsPresentation.swift` + `CrewdenStatusPill` + `ChatStore.applyAgentStatusEvent` | `src/IM/ios/NanoIM/Features/Me/SettingsPresentation.swift`, `src/IM/ios/NanoIM/UI/CrewdenFormKit.swift`, `src/IM/ios/NanoIM/Features/Chat/ChatStore.swift` | **复用** | `agentDisplayStatusLabel` / `agentDisplayStatusTone`（`.degraded -> .warm`）/ `agentDisplayStatusDotColor`（`.degraded -> .orange`）及 `store.agentContacts` 实时更新均已就绪，直接在 `ConversationView` 与 `ThreadView` 候选行复用 |

### 相关历史

- `feat-926`：引入全局 Agent 运行健康态、`agent_processing_failed` 持久化系统提示、脱敏投影、`agent_failure_bounces` 每周期单向防环回流与管理者幂等 `retry-processing`。
- `refactor-945-agent-presence`：统一 Web / Desktop / iOS 六态可用性（`deleted > disabled > stopping > offline > degraded > online`）与头像状态点映射契约。
- `bugfix-987-web-composer-mention`：重构 Web 输入栏 `@提及` 光标触发与 `MentionPicker` 交互，建立了当前候选列表的可达性与测试基线。

## 架构总览

本修复在保持既有 `PA -> IM -> Web/Desktop/iOS` 通信拓扑不变的前提下，于 IM 服务端 `node.delivery_receipt` 入口建立统一的四步失败通知收口管道，在 PA 侧补齐轮次标识兜底，并在 Web/Desktop 与 iOS `@` 提及选择器补齐 `degraded` 暖色状态标识：

```mermaid
flowchart TD
    PA["PA Runtime (global-agent.ts + inbox.ts)<br/>turn/end 失败批量结算，保证稳定 turn_id"] -->|"node.delivery_receipt(failed, turn_id)"| GW["IM Gateway (gateway.ts)"]
    GW --> Health["更新 relay_tasks=failed + upsertAgentHealth(degraded)"]
    Health --> G1{"规则 1：是否寻址到目标 Agent 且非内部回流？<br/>(非 observer / 非 context_only / 非 failure_bounce / addressed_to_agent=true)"}
    G1 -- "否（群旁听/旁观/只读上下文/失败回流自身）" --> Reconcile["reconcileMessageDeliveryStatus<br/>全局 Agent 豁免，原消息保持 completed"]
    G1 -- "是" --> G2{"规则 2：同 (conv, thread_root, agent, epoch, turn_id)<br/>是否已有失败通知？"}
    G2 -- "是（同轮多中继）" --> Coalesce["不新建通知；若 retry_count=0 且未进入重试且本条更新，<br/>原地更新锚点与 system_notice_json 并推 message.reconciled"]
    Coalesce --> BounceCheck["按需为尚未回流的发信 Agent 触发 1 次防环回流<br/>（按本次失败 sourceMsg 计算话题上下文与 source_message_id）"]
    BounceCheck --> Reconcile
    G2 -- "否" --> G3{"规则 3：是否 Agent 发起且同<br/>(conv, agent, health_epoch) 已有通知？"}
    G3 -- "是（Agent 发起且本周期已提示）" --> BounceCheck
    G3 -- "否（真人显式寻址，或本周期首条 Agent 触发）" --> Insert["插入 1 条 agent_processing_failed 通知<br/>写入 agent_failure_notices(turn_id, thread_root_id, health_epoch)"]
    Insert --> BounceCheck
    Health -->|"agent.status_changed(degraded)"| Clients["Web / Desktop & iOS @ 提及选择器<br/>琥珀/橙色头像点 + 暖色 异常/Degraded 标签"]
```

- **改动前**：每条失败的 `relay_task`（含群聊未点名旁听消息、同轮多条中继、同健康周期内重复的 Agent 协作消息）都独立插入 1 条 `agent_processing_failed` 通知；iOS `@` 选择器不显示 `异常` 标签，Web 仅用弱灰标签。
- **改动后**：旁听/旁观消息静默不刷屏；单轮多中继合并为 1 条并锚定最新寻址消息；Agent 发起消息每健康周期每会话封顶 1 条；真人显式寻址仍每轮即时反馈；全路径绝不把原消息标红；Web/Desktop 与 iOS `@` 选择器均清晰醒目展示 `degraded` 异常态。

## 关键决策

### D1. 失败通知的过滤与合并裁决全部由 IM 服务端权威执行，PA 侧仍完整回报每条中继的终态回执
- **理由**：`relay_tasks` 生命周期由 IM 维护，若在 PA 侧丢弃或合并回执会导致 IM 端 `relay_tasks` 永久停留 `sent` 并卡住 `messages.delivery_status = pending`。由 PA 如实上报每条中继的 `failed` 回执（携带稳定 `turn_id`），IM 在单事务内结合 `agent_health.health_epoch`、`agent_failure_notices` 与 `messages` 权威时间序完成过滤、合并与状态聚合，可天然抵御乱序、重连补发与多节点并发。
- **拒绝备选**：在 PA `global-agent.ts` 端提前抑制或合并 `node.delivery_receipt`。会破坏中继状态机完整性，且 PA 不掌握同会话其他 Agent 已触发过的周期通知状态。
- **风险**：当 PA 在极端运行时路径下 `effectiveTurn` 缺失时，同轮回执缺少共享 `turn_id`。缓解：在 `global-agent.ts` 为 `turn/end` 失败增加确定性回退 `turn_id = effectiveTurn !== undefined ? String(effectiveTurn) : \`seq:${event.seq}\``。

### D2. 规则 1（寻址门禁）以中继快照 `metadata.addressed_to_agent` 为主判据，显式排除旁观者、`context_only` 与 `failure_bounce` 自身
- **理由**：`messaging.ts:dispatchMessageRelays` 与 `personal-agent.ts:sourceFacts` 在入队时已统一判定私聊、`@mention`、引用回复、交互回复与群话题跟进并写入 `metadata.addressed_to_agent`。同时显式拦截三类内部/非目标场景：① `metadata.delivery === 'observer'`（PA 旁观未参与会话）；② `metadata.context_only === true`（只读上下文/任务上下文中继）；③ `metadata.failure_bounce === true` 或原消息为 `sender_type === 'system'` 且 `system_notice.kind === 'agent_processing_failed'`（团队多 Agent 共用同一不可用模型时，防止“处理失败防环回流自身再次失败”绕过规则 3 引爆级联公开卡片或向故障方反向回流）。上述三类失败仍更新 `agent_health = degraded` 与中继终态并保持原消息 `completed`，但绝不新增通知或反向回流。对升级前落库的无该布尔字段遗留中继，按 `direct` / `mentioned_agent_ids` / `reply_to_agent_id` / `interaction_reply` / 非 `task_graph` 且非 `agent_processing_failed` 群话题回退判定。
- **拒绝备选**：在 `node.delivery_receipt` 时重新查 `messages` 实时解析正文 `@`，或放行 `failure_bounce` 触发二次失败通知。前者会因改名/删人与投递当下事实漂移；后者在共享上游 503 故障时会产生级联刷屏。
- **风险**：既有单测 `agent-health-projection-and-dedupe.test.ts` 手工构造的最小 `relay_tasks` JSON 未带 `addressed_to_agent: true`。缓解：在 M1 中同步修正该手工夹具并新增显式非寻址与 `failure_bounce` 静默用例。

### D3. 规则 2（同轮合并）以 `(conversation_id, thread_root_id, failed_agent_id, health_epoch, turn_id)` 为唯一键，乱序到达且尚未重试时原地推进至最新有效寻址锚点
- **理由**：加入 `health_epoch` 可避免 Agent 恢复并切换运行引擎/新会话后 `turn_id` 重新从 `1` 计数与历史周期发生唯一键碰撞；加入 `thread_root_id`（主时间线规范化为空串 `''`）确保主时间线与各群话题互不吞没。当同轮多条寻址中继乱序到达时，按 `(created_at, rowid)` 比较新旧（且同轮混有真人 `sender_type === 'user'` 与非真人消息时，真人锚点严格优先于 Agent/系统锚点），仅在既有通知满足 `retry_state === 'failed' && active_retry_relay_id === null && Number(existingNoticeRow.retry_count ?? 0) === 0` 时原地更新 `agent_failure_notices` 与 `messages.system_notice_json` 并广播 `message.reconciled`；若管理员此前已点击过重试（`retry_count >= 1`），即使该次重试再次失败回到 `failed`，迟到的原轮次其他回执也不得篡改已重试过的锚点。
- **拒绝备选**：仅保留先到达的第一条中继作锚点，或省略 `retry_count === 0` 守卫。前者在旧到新顺序到达时会锚定旧消息而非最新提问；后者会导致管理员重试完 `M1` 后被迟到回执静默改锚为 `M2` 甚至造成 `retry_count` 失配。
- **风险**：SQLite 原地 `UPDATE agent_failure_notices SET relay_task_id=?` 后，若旧 `relay_task_id` 再次重传怎么办？因旧 `relay_task_id` 在 `relay_tasks` 表中已置为 `status = 'failed'`，`gateway.ts:1032` 的幂等守卫会在进入失败分支前直接 `ack` 返回，绝不会二次创建通知。

### D4. 规则 3（Agent 发起消息每健康周期封顶 1 条公开通知）与 `agent_failure_bounces` 协同，且复用通知回流精确绑定本次失败消息的话题上下文
- **理由**：在 `(conversation_id, failed_agent_id, health_epoch)` 维度限制 Agent 发起消息（`sourceMsg.sender_type === 'agent'`，同时 `failure_bounce` 已在规则 1 拦截）的公开失败通知为至多 1 条（无论本周期首条通知由真人还是其他 Agent 触发，只要群里已有该故障 Agent 本周期的失败提示，后续 Agent 消息不再叠卡）。同时若当前发信 Agent C 尚未在本 `health_epoch` 收到过防环回流（`recordBounceIfAllowed` 成功），IM 仍以既有通知消息 `N1` 作为记录载体向 Agent C 下发 1 次脱敏 `failure-bounce` 中继，并通过 `dispatchMessageRelays` 的 `failureBounceTargetAgentId` + `bounceSourceMessageId` 覆写参数，按**本次失败的 `sourceMsg`（而非 `N1` 自身所在旧话题）**计算 `threadRelayMetadata`、`thread_root_message_id` 与脱敏 `system_notice.source_message_id`（不修改 `N1` 落库内容），避免主时间线或话题 `T2` 的 Agent C 误收旧话题 `T1` 的 `thread_earlier` 历史与错误 `source_message_id`。同时 `personal-agent.ts` 的 `messageAllowed` 与 `sourceFacts` 兼容查询 `agent_failure_bounces` 表（配轻量索引 `agent_failure_bounces_notice`）以保证 PA 离线重连 `relayEligible` 一致。
- **拒绝备选**：周期封顶时跳过对第二个发信 Agent C 的防环回流，或直接复用 `N1` 的 `threadRelayMetadata`。前者会让 Agent C 持续无感知重试消耗预算；后者会把 `N1` 原话题历史跨话题泄漏给未参与该话题的 Agent C。
- **风险**：需确保 `dispatchMessageRelays` 下发复用回流时绝不改写落库 `N1`，且仍严格禁止投递给 `failed_agent_id` 本身。

### D5. `reconcileMessageDeliveryStatus` 将 `work_mode = 'global'` 的失败中继统一纳入「不倒退标红原消息」豁免
- **理由**：`docs/specs/im/gateway-relay.md` 既定契约明确「全局 Agent 上报入站处理失败时，IM 不再把发送方原消息的 `delivery_status` 倒退标为 `failed`」。过去通过 `EXISTS(agent_failure_notices)` 间接成立，是因为此前每条全局失败中继都必有一条 notice。引入规则 1/2/3 抑制或合并通知后，必须改为 `row.has_failure_notice || row.is_global_agent`（通过 `json_extract(r.payload_json, '$.agent_id')` 关联 `agent_profiles.work_mode = 'global'`），否则群内普通聊天消息会因旁听全局 Agent 故障而被误标红。
- **拒绝备选**：为每条被抑制的中继继续写占位行到 `agent_failure_notices`。会污染业务表语义、膨胀存储并干扰按表计数与重试查询。
- **风险**：`apps/im-server/tests/messaging-model-oracle.ts` 中的 I4 预言机校验依赖原 SQL 逻辑，需在 M1 中同步更新预言机口径。

### D6. Web/Desktop 与 iOS `@` 提及选择器复用既有 6 态 presence 体系补齐 `degraded` 警示样式，无需 HTML 原型
- **理由**：用户已明确沿用既有 `agent-presence` 与 iOS 的琥珀/橙色圆点 + `异常` / `Degraded` 标签语义，未引入新布局或新交互模式（仅样式对齐与状态补齐），按原型边界准则跳过 HTML 原型，直接以组件单测 + 真实浏览器体验审查验收。
  - **Web / Desktop**：将 `.im-agent-lifecycle-badge` 及 `.im-agent-lifecycle-badge.warning` 提升至 `src/IM/frontend/src/styles/global.css` 保证聊天页冷启动即生效，并基于 `--im-warning` / `color-mix(in srgb, var(--im-warning) 14%, transparent)`（配合显式浅/深色高对比度前景与底色，替代原设置页硬编码 `#fff5df` / `#8c5b16` 在深色模式下的对比度隐患）确保浅色与深色主题均清晰可读；`mention-picker.tsx` 在 `c.displayStatus === "degraded"` 时挂 `warning` 样式类；`chat-workspace-page.tsx` 的 `mentionCandidates` 在 `publicAgents` 未命中时回退 `agentsQuery.data`（对齐 `headerAgentContext`），并同步将 `agentsQuery.data` 加入 `mentionCandidates` 的 `useMemo` 依赖数组（`chat-workspace-page.tsx:791`），确保 `agent.status_changed` 更新 `["chat", "agents"]` 缓存后立即重算候选态。
  - **iOS**：`ConversationView.swift` 与 `ThreadView.swift` 的 `completionPanel` 将 `if actor.type == "agent", mentionContact?.displayStatus == .disabled` 扩展为 `if actor.type == "agent", let status = mentionContact?.displayStatus, status != .online`，直接复用 `src/IM/ios/NanoIM/Features/Me/SettingsPresentation.swift`（`agentDisplayStatusLabel` / `agentDisplayStatusTone` / `agentDisplayStatusDotColor`）与 `src/IM/ios/NanoIM/UI/CrewdenFormKit.swift`（`CrewdenStatusPill`），以 `CrewdenStatusPill(text: agentDisplayStatusLabel(status), tone: agentDisplayStatusTone(status), dot: status == .degraded ? agentDisplayStatusDotColor(status) : nil)` 渲染，使 `.degraded` 呈现醒目的暖色 `异常` / `Degraded` 胶囊，同时 `.offline` / `.stopping` / `.disabled` 保持中性灰胶囊，与 Web 100% 对齐。
- **拒绝备选**：仅在 `mention-picker.tsx` 内联硬编码 `style` 或仅在 iOS 单独给 `.degraded` 写特判而不覆盖 `.offline`/`.stopping`。复用既有语义辅助函数能消除跨端漂移。
- **风险**：iOS 候选行宽度较窄时，名称 + 胶囊 + 副标题可能挤压；需对名称与副标题设置合理 `lineLimit(1)` 与 `layoutPriority`（胶囊 `fixedSize()` 不被截断）。

## 接口与数据流

### 数据模型增量（`apps/im-server/src/schema.sql` & `db.ts`）

采用仓内既定安全升级模式（严格对齐 `db.ts:56` 的 `messages_thread_root` 与 `db.ts:178` 的 `users_email_unique`），避免 `db.ts:43` 先执行 `schema.sql` 时在存量表尚未补列的情况下触发 `SqliteError: no such column`：

1. **`apps/im-server/src/schema.sql`**：仅在 `CREATE TABLE IF NOT EXISTS agent_failure_notices (...)` 中补充新库建表列 `thread_root_id TEXT NOT NULL DEFAULT ''`、`turn_id TEXT`、`health_epoch INTEGER`；**绝不**将依赖新列的 `agent_failure_notices_turn`、`agent_failure_notices_epoch` 索引放入 `schema.sql`。
2. **`apps/im-server/src/db.ts`**（严格置于 `db.exec(readFileSync("./schema.sql"))` 之后，紧邻 `addColumn` / `CREATE INDEX` 块）：

```ts
addColumn("agent_failure_notices", "thread_root_id", "TEXT NOT NULL DEFAULT ''");
addColumn("agent_failure_notices", "turn_id", "TEXT");
addColumn("agent_failure_notices", "health_epoch", "INTEGER");
db.exec(
  "CREATE UNIQUE INDEX IF NOT EXISTS agent_failure_notices_turn ON agent_failure_notices(conversation_id, thread_root_id, failed_agent_id, health_epoch, turn_id) WHERE turn_id IS NOT NULL AND health_epoch IS NOT NULL",
);
db.exec(
  "CREATE INDEX IF NOT EXISTS agent_failure_notices_epoch ON agent_failure_notices(conversation_id, failed_agent_id, health_epoch) WHERE health_epoch IS NOT NULL",
);
db.exec(
  "CREATE INDEX IF NOT EXISTS agent_failure_bounces_notice ON agent_failure_bounces(notice_message_id, notify_agent_id)",
);
```

- 存量旧行 `turn_id = NULL`、`health_epoch = NULL`、`thread_root_id = ''`，在 `addColumn` 后创建部分唯一索引不触发任何冲突，也不影响已有旧通知的 `retry-processing` 查询与状态收敛；`agent_failure_bounces_notice` 为 `personal-agent.ts` 按 `(notice_message_id, notify_agent_id)` 查询提供索引支撑。

### 失败回执处理流程（`apps/im-server/src/gateway.ts` & `agent-health.ts`）

```mermaid
sequenceDiagram
    participant PA as PA Runtime (global-agent.ts)
    participant GW as IM Gateway (gateway.ts)
    participant DB as IM SQLite
    participant WS as Conversation Readers / Peer Agents

    PA->>GW: node.delivery_receipt(relay_task_id, failed, turn_id, failure_category, ...)
    GW->>DB: BEGIN TRANSACTION
    GW->>DB: UPDATE relay_tasks SET status='failed', receipt_status='failed'
    GW->>DB: upsertAgentHealth(agent_id, state='degraded', turn_id) -> hr(health_epoch)
    alt 规则 1: 非寻址 / observer / context_only / failure_bounce 自身
        GW->>DB: reconcileMessageDeliveryStatus(message_id) [保持 completed]
    else 规则 2: 同 (conv, thread_root, agent, epoch, turn_id) 已有通知
        GW->>DB: 若 retry_count=0 且未重试且本条更新(真人优先)，原地更新锚点与 system_notice_json
        GW->>DB: 若为 Agent 发起且本周期未回流，recordBounceIfAllowed
        GW->>DB: reconcileMessageDeliveryStatus(message_id) [保持 completed]
    else 规则 3: Agent 发起且同 (conv, agent, epoch) 已有通知
        GW->>DB: 若本周期未回流该发信 Agent，recordBounceIfAllowed
        GW->>DB: reconcileMessageDeliveryStatus(message_id) [保持 completed]
    else 规则 4 / 首条 Agent 通知
        GW->>DB: INSERT messages(agent_processing_failed) + INSERT agent_failure_notices
        GW->>DB: 若为 Agent 发起，recordBounceIfAllowed
        GW->>DB: reconcileMessageDeliveryStatus(message_id) [保持 completed]
    end
    GW->>DB: COMMIT
    GW-->>WS: publishAgentHealth (若 health 变化)
    GW-->>WS: publishMessages(新建) 或 broadcast message.reconciled(锚点推进)
    GW-->>WS: dispatchMessageRelays(failure-bounce，带 bounceSourceMessageId，不发给 failed_agent_id)
    GW-->>PA: ack({ relay_task_id })
```

#### 核心辅助契约
- `isRelayAddressedToAgent(payload, sourceMsg)`（`agent-health.ts`）：
  1. 若 `meta.delivery === 'observer' || meta.context_only === true || meta.failure_bounce === true` → 立即返回 `false`；
  2. 若 `sourceMsg?.sender_type === 'system'` 且其 `system_notice?.kind === 'agent_processing_failed'`（或 `payload.message?.system_notice?.kind === 'agent_processing_failed'`）→ 立即返回 `false`（防止共享模型故障时失败防环回流自身再次失败引发级联通知或反向回流）；
  3. `typeof meta.addressed_to_agent === 'boolean'` → 直接返回 `meta.addressed_to_agent`；
  4. 遗留缺省回退：`meta.conversation_type === 'direct' || mentionedIncludesAgent || meta.reply_to_agent_id === agentId || interactionReplyAgentId === agentId || (Boolean(sourceMsg?.thread_root_id) && systemNoticeKind !== 'task_graph')`。
- `shouldAdvanceCoalescedAnchor(existingSource, incomingSource)`（`agent-health.ts`）：
  - 严格以 `existingIsHuman = existingSource.sender_type === 'user'`、`incomingIsHuman = incomingSource.sender_type === 'user'` 判定真人消息（绝不将 `sender_type === 'system'` 误判为真人）；
  - 若 `existingIsHuman && !incomingIsHuman` → `false`（不让同轮 Agent/系统消息覆写真人重试锚点）；
  - 若 `!existingIsHuman && incomingIsHuman` → `true`（同轮真人消息优先成为重试锚点）；
  - 否则比较 `(incoming.created_at, incoming.rowid) > (existing.created_at, existing.rowid)`。
- **规则 2 原地推进锚点守卫与精确字段契约**（`gateway.ts`）：
  - 前置守卫：`existingNotice.retry_state === 'failed' && existingNoticeRow.active_retry_relay_id === null && Number(existingNoticeRow.retry_count ?? 0) === 0` 且 `shouldAdvanceCoalescedAnchor(existingSource, incomingSource)` 为真。
  - `agent_failure_notices` 更新列：`UPDATE agent_failure_notices SET relay_task_id=?, source_message_id=?, updated_at=? WHERE notice_message_id=?`（保留 `thread_root_id`、`turn_id`、`health_epoch`、`retry_count`、`active_retry_relay_id`、`created_at` 不变）。
  - `messages` 合并更新字段：`system_notice_json` 基于 `existingNotice` 精确覆写 `{ source_message_id: String(relay.message_id), relay_task_id: String(p.relay_task_id), failure_category: category, failed_model: failedModel, detail, failed_at: ts, notify_agent_id: notifyAgentId ?? existingNotice.notify_agent_id ?? null }`，保持 `kind`、`agent_id`、`agent_display_name`、`turn_id`、`retry_state`（`'failed'`）、`retry_count`（`0`）不变；同步更新 `messages.content = desensitizedFailureNoticeContent(displayName, category)` 并经 `message.reconciled` 广播。
- `reconcileMessageDeliveryStatus`（`collaboration.ts`）：
  - 在查询非取消中继任务时增加 `EXISTS(SELECT 1 FROM agent_profiles ap WHERE ap.agent_id = json_extract(r.payload_json, '$.agent_id') AND ap.work_mode = 'global') AS is_global_agent`；
  - 判定 `nextStatus` 时，`row.has_failure_notice || row.is_global_agent` 均不触发原消息 `delivery_status = 'failed'`。
- `dispatchMessageRelays`（`messaging.ts`）与 `personal-agent.ts`：
  - `dispatchMessageRelays` options 支持可选 `failureBounceTargetAgentId?: string` 与 `bounceSourceMessageId?: string`：
    - `failureBounceTargetAgentId` 存在时优先于 `m.system_notice.notify_agent_id` 作为单向回流目标校验（依然严禁等于 `failureBounceFailedAgent`）；
    - `bounceSourceMessageId` 存在时（规则 2/3 复用既有通知 `N1` 向新发信 Agent C 回流），**不修改落库 `N1`**，但在构造发往 Agent C 的中继载荷时以 `bounceSourceMessageId` 调用 `threadRelayMetadata(this.db, bounceSourceMessageId, a.agent_id)`（主时间线则无 `thread_root_message_id` / `thread_earlier`，话题 `T2` 则准确携带 `T2` 元数据），并将脱敏后的 `relayMessagePayload.system_notice.source_message_id` 设为 `bounceSourceMessageId`、同步 `relayMessagePayload.thread_root_message_id` 为 `bounceSourceMessage` 所属话题根（或 `undefined`）；
  - `personal-agent.ts` 的 `messageAllowed` 与 `sourceFacts` 在判定 `trustedSystemFailureNotice` 时，除 `sysNotice.notify_agent_id === b.agent_id` 外，额外允许命中 `EXISTS(SELECT 1 FROM agent_failure_bounces WHERE notice_message_id=? AND notify_agent_id=?)`（由 `agent_failure_bounces_notice` 索引支撑），确保 PA 离线重连后经 `relayEligible` 仍可正常投递共享防环回流。
- 既有分支不变性：
  - `retryNoticeRow` 分支（`active_retry_relay_id = p.relay_task_id`）位于规则 1–4 之前，管理者手动点击「重试」的原地更新与恢复语义完全不变；
  - `isInterruptedReceipt`（`cancelled` / `aborted` / `interrupted`，如 `/stop`）不进入失败通知分支，保持不降级、不落通知、不标红语义不变。

### PA 侧最小补强（`packages/personal-assistant/src/`）
- `global-agent.ts`（第 2305–2314 行）：`turn_id: effectiveTurn !== undefined ? String(effectiveTurn) : \`seq:${event.seq}\``，确保同一次 `turn/end` 失败结算出的全部中继（含 `completedInputs` 与 `settleWake`）必带同一非空 `turn_id`。
- `inbox.ts`（第 545–549 行）：`unconsumedInputsForWake` 补齐 `ORDER BY i.seq ASC`，保证批量唤醒结算顺序确定。

### 模型上下文、随包 Skill 与评测底座影响判定
- 本次不改变工具 schema、Prompt 指令、Inbox 读取投影格式、`agent_processing_failed` 回流载荷结构、`packages/personal-assistant/assets/skills/` 随包内置 Skill 或 `runtime-assembly.ts` / `evals/` 离线评测宿主接线；仅收口公开系统通知去重与前端/iOS `@` 候选异常态展示，因此**无 Agent Context Engineering 变更，不触发 `agent-context-review` 与离线评测宿主同步**。

## 五端对齐矩阵

| 平台 | 处置方式 | 影响与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 修改 `src/IM/frontend/src/features/chat/components/mention-picker.tsx`、`chat-workspace-page.tsx` 与 `src/IM/frontend/src/styles/global.css`，使群聊与话题 `@` 提及选择器对 `degraded` Agent 稳定展示琥珀色头像点与暖警示色 `异常`/`Degraded` 标签（并支持冷启动样式与己方 Agent 回退）；通过 Vitest、前端构建及隔离真实栈 Chromium 实测与录屏验证 |
| `Desktop (macOS)` | `shared` | 桌面主窗口 WebView 直接复用 `src/IM/frontend` 构建产物，实时事件与 `@` 提及选择器行为完全共享，不改动 `apps/desktop/` 原生宿主代码；由 Web 端构建与浏览器实测覆盖 |
| `Desktop (Windows)` | `shared` | 同上，Windows 桌面主窗口 WebView 复用 `src/IM/frontend` 构建产物，不改动 Windows 原生宿主代码；由 Web 端构建与浏览器实测覆盖 |
| `iOS` | `native-sync` | 修改 `src/IM/ios/NanoIM/Features/Chat/ConversationView.swift` 与 `ThreadView.swift` 的 `@` 提及候选行，复用 `src/IM/ios/NanoIM/Features/Me/SettingsPresentation.swift` 与 `src/IM/ios/NanoIM/UI/CrewdenFormKit.swift`（`CrewdenStatusPill`）补齐 `.degraded` 暖色 `异常`/`Degraded` 胶囊及其他非 `.online` 状态胶囊，并补充 iOS 单元测试验证 |
| `Node (macOS / Windows / Linux)` | `shared` | `apps/node` 跨 macOS / Windows / Linux 统一复用 `@nano/personal-assistant`（`global-agent.ts` 失败回执 `turn_id` 兜底与 `inbox.ts` 确定性顺序），不涉及平台特定宿主差异，无需修改 `apps/node/`；由 `packages/personal-assistant` Vitest 测试覆盖 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 组 1 · 代码与契约审查 | 四条失败通知收口规则（寻址门禁、同轮乱序合并与锚点推进、Agent 发起每周期封顶及多 Agent 防环回流、真人显式寻址即时反馈）、`reconcileMessageDeliveryStatus` 全局豁免、存量 DB 平滑升级、PA `turn_id` 兜底及 Web/iOS `@` 提及选择器改动是否严谨无回归；delta-spec 与 canonical spec 及五端对齐矩阵是否准确闭合 | `change-code-review`（Gate 4） | 审查最终 diff、`pnpm --dir apps/im-server test`、`pnpm --dir packages/personal-assistant test`、`pnpm --dir src/IM/frontend test`、`pnpm --dir src/IM/frontend build`、iOS 测试构建（`./src/IM/ios/scripts/build.sh test`）、`./scripts/docs-check`、`python3 scripts/check_platform_parity.py` 及 delta-spec 对账 |
| 组 2 · 群聊失败通知收口与 `@` 选择器真实体验审查 | 在隔离真实栈浏览器（桌面 1440×900）中：降级 Agent 在群聊主框与话题 `@` 提及选择器是否清晰呈现琥珀点 + 暖色 `异常` 标签（且恢复后实时收敛）；群内非寻址普通消息失败是否零通知且原消息不标红；同轮多条寻址消息失败是否仅出 1 条提示并锚定最新消息；Agent 持续失败是否同周期封顶 1 条；真人再次显式 `@` 是否保留即时反馈 | `frontend-experience-review` + `product-journey-review`（Gate 4，合并同组共享隔离 worktree IM 现场） | 共享运行中的 worktree 隔离 IM（`./scripts/e2e-up.sh --profile daily` 或隔离本地栈）与真实 Chromium 浏览器交互实测、截图与录屏复核（iOS 原生 `@` 候选异常态由 iOS 单元测试 + Swift 源码与构建核验） |

**关键旅程录屏**: 在最终受审版本使用同一隔离 Web 现场，以 Playwright 录制 1 条 Web 桌面（1440×900）短录屏，覆盖：① 群聊中将测试全局 Agent 置为 `degraded` 后打开主聊天与话题 `@` 提及选择器展示琥珀头像点与暖色 `异常` 标签；② 群内发送非寻址普通消息并触发失败回执后消息流无刷屏通知且原气泡保持正常；③ 同轮多条 `@` 寻址失败仅收敛为 1 条失败通知且真人再次显式 `@` 仍即时反馈。录屏保存至 `~/.cache/nano-evidence/journeys/bugfix-1014-group-failure-notice-spam/`，自看关键帧后在交付回复中提供给用户（不提交进仓库）。

## 契约层增量 (delta-spec)

- **IM Gateway Relay**：`docs/specs/im/gateway-relay.md` — 增量见 [specs/im/gateway-relay.md](specs/im/gateway-relay.md)（`MODIFIED` `全局 Agent 运行健康态与入站处理失败结构化系统提示及重试`，明确非寻址群旁听静默、同轮多中继合并及锚定最新消息、Agent 发起消息每健康周期每会话 1 条上限、真人显式寻址保留每轮即时反馈以及所有全局失败均不倒退标红原消息）。
- **IM Web Chat UX**：`docs/specs/im/web-chat-ux.md` — 增量见 [specs/im/web-chat-ux.md](specs/im/web-chat-ux.md)（`MODIFIED` `群聊 @ 候选列表展示可读身份而非内部 ID`，补充 `degraded` 异常态琥珀头像点与暖色 `异常`/`Degraded` 标签及实时恢复收敛）。
- **IM iOS Client**：`docs/specs/im/ios-client.md` — 增量见 [specs/im/ios-client.md](specs/im/ios-client.md)（`MODIFIED` `iOS 独立客户端保持 IM 业务与权限契约`，补充 `ConversationView` 与 `ThreadView` `@` 提及选择器对 `.degraded` 暖色 `异常`/`Degraded` 胶囊及其他非 `.online` 状态胶囊的跨端对齐）。
- **Gateway Global Agent**：`docs/specs/gateway/global-agent.md` — `no spec delta`（PA 侧仅增强 `turn/end` 失败回执 `turn_id` 兜底与未消费唤醒查询排序，属于支撑 IM 同轮合并契约的内部可靠性细节，不改变任何面向模型或用户的 Gateway 契约）。
- **IM Conversations / Desktop / Node / Product Contracts**：`no spec delta`（Desktop 经 WebView 共享前端，Node 共享 PA 包，共享线协议未变）。

## 风险与回退

- **风险 1（既有测试夹具受新规则影响）**：
  - `apps/im-server/tests/agent-health-projection-and-dedupe.test.ts` 第 182 行手工插入的群聊 `relay_tasks` 仅含 `metadata: { conversation_type: 'group' }` 而未标 `addressed_to_agent: true`；新规则下会被视作非寻址群消息而静默。需在该测试中为预期产生通知的用例补上 `addressed_to_agent: true`，并新增独立的非寻址群消息静默断言。
  - `apps/im-server/tests/agent-health-and-failure-feedback.test.ts` 第 156–167 行测试 `health`（Agent）在同一 `health_epoch` 发送第二条私聊消息失败；新规则下不仅不发第二条 bounce，也不再新增第二条 `agent_failure_notices` 行，且原消息保持 `completed`，需同步强化该断言。
  - `apps/im-server/tests/messaging-model-oracle.ts` 第 181–189 行的 I4 预言机需与 `reconcileMessageDeliveryStatus` 保持同一全局 Agent 豁免口径。
- **风险 2（同轮合并与重试状态的竞态）**：
  - 若用户在同轮首个回执落盘后点击「重试」（无论仍在重试中 `active_retry_relay_id IS NOT NULL`，还是该次重试已再次失败并回到 `retry_state === 'failed'` 且 `retry_count >= 1`），随后同轮第二个迟到回执才到达。缓解：原地推进锚点严格要求 `active_retry_relay_id IS NULL && retry_state === 'failed' && Number(existingNoticeRow.retry_count ?? 0) === 0`，已触发过重试或已恢复的通知绝不被迟到回执篡改锚点，只静默收敛该中继与原消息状态。
- **风险 3（iOS `@` 选择器窄屏布局挤压）**：
  - 较长 Agent 名称 + `异常` 胶囊 + 归属副标题可能在窄屏 iPhone 上挤压。缓解：名称与副标题均设 `.lineLimit(1)`，状态胶囊设 `.fixedSize()` 优先保持完整可读。
- **回退方案**：数据库变更仅为可空/默认值的增量列与索引，不改写存量数据，不破坏旧查询；若上线后需回退，直接回退本 PR 代码即可无损恢复，存量表增量列可安全保留。

## 一次性部署迁移

无。`apps/im-server/src/schema.sql` 仅为新库 `agent_failure_notices` 建表定义补列，所有新增索引均置于 `apps/im-server/src/db.ts` 的 `db.exec(schema.sql)` 与 `addColumn` 之后创建（采用带 `WHERE turn_id IS NOT NULL AND health_epoch IS NOT NULL` 的部分唯一索引），存量旧库启动零崩溃、旧行无需迁移且无冲突风险。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离本地 IM + Web 前端（worktree） | `./scripts/e2e-down.sh` | `pnpm --dir src/IM/frontend build && ./scripts/e2e-up.sh --profile daily` | `source .e2e-ports.env && curl -fsS "$IM_URL/health"` |

**Review 驱动方式**:
1. 自动化验证：在 worktree 根目录依次运行 `pnpm --dir apps/im-server test`、`pnpm --dir packages/personal-assistant test`、`pnpm --dir src/IM/frontend test`、`pnpm --dir src/IM/frontend build`、`./src/IM/ios/scripts/build.sh test`、`./scripts/docs-check`、`python3 scripts/check_platform_parity.py`。
2. 真实隔离栈浏览器验证：启动上述隔离栈，进入测试群聊（主时间线与群话题），结合测试节点健康上报/模拟失败回执与 Chromium 实际交互验证：① `@` 提及选择器对 `degraded` Agent 的琥珀点 + 暖色 `异常` 标签展示及恢复后实时收敛；② 非寻址群消息失败无通知且原消息不标红；③ 同轮多条寻址失败仅出 1 条提示且重试锚定最新消息；④ Agent 发起消息同周期封顶 1 条；⑤ 真人新轮次显式 `@` 即时反馈。

**验收前置**: 无仓库外外部账号或收费凭据依赖；隔离栈使用本地 SQLite 与 `--profile daily`；iOS 测试依赖本机已安装的 Xcode / iOS Simulator 工具链（按 `src/IM/ios/scripts/build.sh test` 既定本地环境执行）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 群聊失败通知去重收敛与跨端 `@` 选择器异常态提示 | 无 | A | `apps/im-server/src/`（`schema.sql`、`db.ts`、`agent-health.ts`、`gateway.ts`、`collaboration.ts`、`messaging.ts`、`personal-agent.ts` 及测试）、`packages/personal-assistant/src/`（`global-agent.ts`、`inbox.ts` 及测试）、`src/IM/frontend/src/`（`features/chat/components/mention-picker.tsx`、`features/chat/chat-workspace-page.tsx`、`styles/global.css` 及测试）、`src/IM/ios/NanoIM/Features/Chat/`（`ConversationView.swift`、`ThreadView.swift` 及 iOS 单测） | **[reviewer]** 1. 群聊未寻址普通消息、PA 旁观、`context_only` 及 `failure_bounce` 自身中继在降级全局 Agent 上失败时，更新 `agent_health=degraded`、不插入 `agent_processing_failed` 通知也不反向回流、原消息保持 `completed`。 2. 同一失败轮次在同 `(conversation_id, thread_root_id, failed_agent_id)` 内结算多条寻址中继（无论到达顺序）至多产出 1 条通知，且在 `retry_count = 0` 未重试前提下锚定最新寻址消息（同轮真人 `user` 优先于 Agent），已重试过的通知不被迟到回执覆写锚点；跨话题/跨会话各自独立反馈，管理者重试原地收敛正常。 3. Agent 发起消息在同 `(conversation_id, failed_agent_id, health_epoch)` 内至多产出 1 条公开失败通知（不同发信 Agent 仍可获本周期 1 次防环回流且按自身本次失败消息计算话题上下文与 `source_message_id`，不串入原通知旧话题历史），恢复健康后进入新周期允许重新提示。 4. 真人显式寻址（私聊/`@`/引用/交互/群话题）在每个新失败轮次保留即时反馈且无冷却吞没，既有名称与脱敏文案不变。 5. Web/Desktop 与 iOS 原生群聊及话题 `@` 提及选择器清晰展示 `degraded` 暖色 `异常`/`Degraded` 标识与头像状态点并随 `agent.status_changed` 实时更新。 **[worker]** 1. 补齐 `apps/im-server`（含“预建旧版 `agent_failure_notices` 表 → `openDatabase()`”真实存量升级与索引验证、四条规则含 `failure_bounce` 自身静默、乱序锚点推进与 `retry_count >= 1` 防覆写、跨话题多 Agent 防环回流含 PA、`reconcileMessageDeliveryStatus` 豁免与 `messaging-model-oracle` 对齐）、`packages/personal-assistant`（`turn_id` 兜底与唤醒顺序）、`src/IM/frontend`（`mention-picker` 浅/深色暖色 `degraded` 样式与实时更新、冷启动样式、owned-agent 回退及 `agentsQuery.data` 依赖）及 iOS（`ConversationView` / `ThreadView` 提及候选状态胶囊）的单元与回归测试并全绿。 2. 本地验证通过：`pnpm --dir apps/im-server test`、`pnpm --dir packages/personal-assistant test`、`pnpm --dir src/IM/frontend test`、`pnpm --dir src/IM/frontend build`、`./src/IM/ios/scripts/build.sh test`、`./scripts/docs-check`、`python3 scripts/check_platform_parity.py`。 3. 在隔离 Web 真实浏览器复测全部关键旅程并录制短录屏保存至 `~/.cache/nano-evidence/journeys/bugfix-1014-group-failure-notice-spam/`。 |
