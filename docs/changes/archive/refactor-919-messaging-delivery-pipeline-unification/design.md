# refactor-919: 收口消息投递与 PA 观察管线并根治同源基础链路缺陷 — 技术方案

> 对齐: motivation.md v2

## Changelog

## 现状分析

### 涉及范围
- `apps/im-server/src/`：消息写入与中继（`messaging.ts`、`message-records.ts`、`message-input.ts`、`gateway.ts`、`chat-streaming.ts`、`personal-actions.ts`、`relay-delivery.ts`）、PA 观察与权限（`schema.sql`、`db.ts`、`personal-agent.ts`、`conversation-access.ts`、`task-context-access.ts`、`collaboration.ts`、`work.ts`、`event-sources.ts`）。
- `packages/personal-assistant/src/`：PA 入站审阅与纯主人私有域准入、以及发送路径目标解析（`global-agent.ts`、`personal-assistant.ts`）。
- `scripts/contract-inventory/`：静态契约对账脚本，新增写入口旁路与附件上限常量检查。

### 既有约束
- 严守 `AGENTS.md` 架构红线：`apps/im-server` 不依赖 DSH；`packages/personal-assistant` 不 import `apps/im-server`；对外 HTTP/WS wire schema 保持向后兼容，不破坏 `packages/product-contracts` 客户端生成物。
- `scripts/check_platform_parity.py` 监控 `apps/im-server/src/` 变更，节点侧改动均在三端共享包 `packages/personal-assistant/src/`，不修改 `apps/node/` 壳层，因此 `## 五端对齐矩阵` 中 `Node (macOS / Windows / Linux)` 须声明为 `shared`。
- `apps/im-server/src/db.ts:124-146` 的历史迁移 `owner-direct-wechat-view-v1` 在 `schema.sql` 之后执行并会 `DROP/CREATE` 覆写 `owner_direct_agent_messages` 视图，因此本次视图与触发器更新必须同时写入 `schema.sql` 并在 `db.ts` 历史迁移**之后**通过独立幂等迁移刷新。

### 可复用能力
- **复用并扩展 `apps/im-server/src/messaging.ts:enqueueRelays`**：升级为 IM 服务端唯一的中继入队门面 `dispatchMessageRelays`（支持 `direct` / `group`、保留 `reply_to_agent_id` 与 `threadRelayMetadata`、检查 `chatAllowed` 与 `personal.messageAllowed`、兼容纯附件消息），替代 `gateway.ts:relayMessage`、`gateway.ts:groupReply`、`publishAgent` inline 循环和 `chat-streaming.ts` 的零散调用。
- **复用 `apps/im-server/src/collaboration.ts:isPureOwnerPrivateConversation`**：由服务端在 `sourceFacts` / `admitSource` 中结合发送者档案权威计算消息级事实 `trusted_owner_only_agent_sender`，确保出站与入站信任边界完全同源且不受后续退群变动绕过。
- **复用 `apps/im-server/src/messaging.ts:validateReferences` / `copyReferences`**：将其用于 `publishAgent` 的跨会话原生附件 URL 复制与正文引用校验，并借助已有的确定性 `source_key = 'fork:<source>:<imageId>'` 做无副作用只读查表以保证同 `operationId` 幂等重试不误报 409。
- **复用 `scripts/contract-inventory/index.ts`**：直接扩展静态检查器，自动接入 `pnpm inventory:contracts` 与 CI `backend-checks`。

### 相关历史
- `bugfix-914`（PR #695）：引入 PA 披露审阅 `on_demand_image` 与 `MAX_PERSONAL_REVIEW_IMAGES = 9`，但普通消息显式附件上限 `5` 仍以魔法数字散落各处（含 `personal-actions.ts:102, 273`、`messaging.ts:648, 680, 831`、`message-records.ts:147`）。
- `bugfix-918`（PR #698）：局部修复了 `personal-actions.ts` 正文链接附件落入 `attachments_json` 与 `publishAgent` 按 `conversation_id` 发双 Agent 私聊漏中继的问题，并在 `pa-forwarded-attachments-and-agent-dm-relay.test.ts:251-253` 确立了“无主人 PA 参与私聊走 `relay_tasks`、不重复写 `pa_source_events`”契约。本 unit 承接该契约完成架构级收口。

## 架构总览

改动前，消息持久化后的“附件校验/复制 + `relay_tasks` 入队 + PA 观察触发”分散在 4 条写路径与 2 套中继实现中；改动后统一收敛到单一投递门面与单一权限真源：

```mermaid
flowchart LR
  subgraph Callers["消息产生入口"]
    C1["POST /messages (send)"]
    C2["agent.message (publishAgent)"]
    C3["PA commit (persistLocalPublication)"]
    C4["Streaming (message_completed)"]
  end

  subgraph Core["唯一领域门面 (Messaging)"]
    A["normalizeAttachments & copyReferences<br/>(MAX_MESSAGE_ATTACHMENTS)"]
    D["dispatchMessageRelays(m, opts)<br/>(单套事务内 relay_tasks 入队)"]
    W["postCommitWake(events)<br/>(事务提交后再唤醒 PA / drain)"]
  end

  subgraph PA["PA 观察与入站准入"]
    T["SQLite Trigger: personal_observation_event<br/>(仅非 running 终态 + 主人参与会话 + 主人或PA群话题)"]
    N["Node PA Ingest / Admit / Drain<br/>(服务端逐消息 trusted_owner_only_agent_sender 对称直通<br/>外部附件三路径统一 fail-closed)"]
  end

  C1 --> A --> D --> W
  C2 --> A
  C3 --> A
  C4 --> D
  W --> T --> N
```

下面这张状态图刻画本次重点治理的 **PA 双通道入站状态机**（消除 `running` 占位消息污染与 `Relay input identity conflict`）：

```mermaid
stateDiagram-v2
  [*] --> Running: Single-Thread turn_start<br/>(delivery_status='running', content='')
  Running --> Discarded: message_discarded<br/>(不触发 PA 观察)
  Running --> Completed: message_completed<br/>(写入最终 content)

  state "终态投递与观察触发点" as Trigger {
    Completed --> PaObservation: personal_observation_event<br/>(仅 delivery_status != 'running', 主人参与会话)
    Completed --> DirectOrGroupRelay: dispatchMessageRelays<br/>(direct + group 统一入队, 含无主人 PA 参与私聊)
  }

  PaObservation --> InboxAdmitted: 终态一致 content<br/>(observer/owner)
  DirectOrGroupRelay --> InboxAdmitted: 同 content 幂等合并<br/>(owner 或 trusted_owner_only_agent_sender)
  DirectOrGroupRelay --> FailClosed: 非纯主人私有域且含附件<br/>(ingest / admit / drain 三路径统一拒绝)
```

## 关键决策

### 1. **合并 `enqueueRelays` 与 `gateway.relayMessage` 为唯一事务内分发门面 `dispatchMessageRelays`**
- **理由**：双套 `INSERT INTO relay_tasks` 实现是中继不对称的根源。合并后，所有终态消息（`POST /messages`、`publishAgent`、`persistLocalPublication`、`chat-streaming.message_completed`）在写入数据库同一事务内调用唯一的 `dispatchMessageRelays(message, options)`，再于事务提交后统一 `deliverRelays` 与 `wake`：
  - 支持 `direct` 与 `group`（`direct` 覆盖所有非发送者的活跃可写 Agent；`group` 检查 `threadAddressesAgent`，对 Agent 发言跳过空消息与 `NO_REPLY`，但**保留纯附件消息** `!m.content.trim() && !m.attachments.length && !m.interactive && !m.task_cards?.length`）；
  - 统一校验 `chatAllowed` 与 `personal && !this.ctx.personal!.messageAllowed(personal, m)`，阻止已拉黑联系人的私聊消息入队；
  - 统一注入 `deliveryFacts`、`threadRelayMetadata`、`reply_to_agent_id`（满足 `packages/personal-assistant/src/attention.ts:9` 消费）、`source_agent_id`、`sender_display_name`；
  - 对 `chat-streaming.ts:message_completed`：在 `records.complete(m, p)` 之后重新读取最新投影 `const completed = records.message(m.id)`，仅当 `completed.delivery_status === 'completed'` 时调用 `dispatchMessageRelays`（自然跳过失败 run 与 `NO_REPLY`，同时打通 Single-Thread Agent 在双 Agent 私聊中的流式回复中继）；
  - 对 `publishAgent`：在 `transaction(db, ...)` 内调用 `dispatchMessageRelays`（沿用 `agent-dm:${m.id}:${agentId}` / `agent-reply:${m.id}:${agentId}` 等确定性幂等键，兼容既有测试与 `bugfix-918` 断言），再于提交后 `deliverRelays`。
- **拒绝备选**：继续在 `chat-streaming.ts`、`gateway.ts`、`messaging.ts` 各自补 `if` 分支（会继续制造漂移）。
- **风险**：部分既有单测通过 `ctx.gateway.groupReply` 观察或桩测群回复，保留 `gateway.groupReply(messageId, options)` 作为薄委托壳转发到 `messaging.dispatchAgentMessageRelays(messageId, options)` 以避免打断旧单测入口，真正清理 mock 模板归 Unit 2 (`feat-920`)。

### 2. **PA 观察触发器与视图精准收口，并在 `db.ts` 历史迁移之后幂等重建**
- **理由**：
  1. **无主人 PA 参与会话不扩入 `personal_observation_event`**：统一 `dispatchMessageRelays` 后，PA 作为参与者的无主人会话（如 PA ↔ 健康助手双 Agent 私聊，无论是 Global `publishAgent` 还是 Single-Thread `message_completed`）全部经 `relay_tasks` 唯一可靠送达，**不**在 `personal_observation_event` 中扩入 `agent:<pa>`，避免双通道冗余事件并严格保持 `bugfix-918`（`pa-forwarded-attachments-and-agent-dm-relay.test.ts:251-253`）既定契约。
  2. **`personal_observation_event` 精准修复 3 点**：
     - 增加 `AND NEW.delivery_status != 'running'`，杜绝 Single-Thread `turn_start` 空壳消息污染 observer PA 或引发 participant PA `Relay input identity conflict`；
     - 群话题放行条件由仅查 `agent:'||b.agent_id` 扩展为 `fu.username='agent:'||b.agent_id OR f.user_id=b.owner_user_id`，使 observer PA 可观察主人已关注/参与/被 @ 的群话题（同时保持“主人与 PA 均未关注的话题不进入 PA 观察批”）；
     - 移除从未被写入 `conversation_events` 的死事件名 `'conversation.membership_changed'`、`'task_graph.changed'`。
  3. **`personal_membership_revoked` 增加 `AND b.status='active'`**，与 `personal_observation_event` 保持一致。
  4. **`owner_direct_agent_messages` 精准排除外部同事影子私聊、保留主人本人绑定影子私聊**：在 `m.sender_source_id IS NULL` 分支限定：
     `(c.external_source IS NULL OR (c.config_agent_id=a.agent_id AND c.external_source='feishu' AND EXISTS (... c.external_chat_id='feishu:'||app_id||':dm:'||owner_open_id)) OR (c.config_agent_id=a.agent_id AND c.external_source='wechat' AND EXISTS (... c.external_chat_id='wechat:'||bot_id||':dm:'||owner_user_id)))`，既堵住 Web IM 往外部同事影子私聊发言绕过 `owner_only` 的漏洞，又完整保留主人在 Web IM 往本人飞书/微信 1:1 影子私聊发言的逐人回执与 `owner_only` 可达性。
  5. **`db.ts` 迁移顺序保证**：在 `schema.sql` 更新上述定义的同时，于 `db.ts` 中 `migrate("owner-direct-wechat-view-v1", ...)` **之后**新增 `migrate("messaging-pipeline-views-triggers-v1", ...)` 显式 `DROP VIEW/TRIGGER IF EXISTS` 并重建，确保新库与存量库都不被历史迁移回滚。
  6. **严格事务提交后唤醒 PA**：`messaging.ts:publishEvent` 在 `publish === false`（事务内）不再提前调用 `personal.wake`；改为在事务提交后的所有权威出口统一唤醒 PA：`publishMessages`、`chat-streaming.ts` 提交后、`removeParticipant`、`deleteDirectConversation`、`dissolveConversation`、`updateConversation`（可见性变更后）以及 `publishCollaborationScopeTransitionEffects`（绝不在事务内的 `retireTeamBacklog` 中唤醒）。

### 3. **PA 纯主人私有域入站信任由服务端逐消息权威判定，正文与附件三路径统一口径**
- **理由**：会话当前成员会随踢人/离群变化，仅靠会话级 `isPureOwnerPrivateConversation` 无法防止“曾发带毒附件的 `team`/`project` 助手被移出群后，其历史消息绕过 fail-closed”。
- **具体方案**：
  1. 在 IM 服务端 `personal-agent.ts:sourceFacts` 与 `admitSource` 中权威计算并下发消息级字段 `trusted_owner_only_agent_sender: boolean`：仅当同时满足 **(a)** `isPureOwnerPrivateConversation(db, m.conversation_id, b.owner_id, b.agent_id)`、**(b)** `m.sender_type === 'agent'`、**(c)** `!representedBy(m.id)`、**(d)** `m.sender_user_id` 对应非 stale 的同主人且当前 `collaboration_scope === 'owner_only'` 的 `agent_profiles`（且非 PA 自身）时为 `true`；否则一律 `false`。
  2. 在 `packages/personal-assistant/src/` 抽取唯一共享谓词 `isTrustedPersonalInput(metadata)`：`metadata.personal_is_owner === true || metadata.personal_trusted_task_notice === true || metadata.personal_delivery !== 'participant' || metadata.personal_trusted_owner_only_agent === true`。
  3. `global-agent.ts:ingestAdmitted`、`personal-assistant.ts:admit`（含手工 `inbox(action="review")`）、`personal-assistant.ts:drainConversationReviews` 三处统一复用该谓词：
     - 命中 `isTrustedPersonalInput` 时，正文与结构化附件统一进入 `admitTrusted`（严格保持 `personal_is_owner = false`，绝不授予主人授权或 `/new`/`/stop` 控制指令资格）；
     - 未命中且 `input.message.attachments.length > 0` 时，三条路径（含手工 `admit()`）统一 fail-closed 返回 `'Input review attachment projection is unavailable'`，彻底封堵手工重审绕过。

### 4. **`publishAgent` 支持跨会话原生附件校权复制与幂等重试归一化，并统一附件上限常量**
- **理由**：
  1. 在 `apps/im-server/src/message-input.ts` 定义并导出 `MAX_MESSAGE_ATTACHMENTS = 5`，替换 `messaging.ts:648, 680, 831`、`message-records.ts:147`、`personal-actions.ts:102, 273` 中的全部硬编码 `5`。
  2. `publishAgent` 对 `p.attachments` 与 `p.text` 中的 `/im/v1/conversations/<source>/(images|attachments)/<id>` 统一校权并调用 `validateReferences` / `copyReferences` 复制到目标会话（跨会话附件自动写入目标 `message_images` 与 `messages.attachments_json`），使 Global Agent 及 PA 发往主人私聊均可直接跨会话转发原生附件。
  3. **幂等重试防 409**：新增无写入副作用的只读归一化方法 `normalizeExistingReferences(targetCid, value)`，利用 `copyReferences` 已有的确定性 `source_key = 'fork:<source>:<imageId>'` 将重试入参中的跨会话源 URL 映射为目标会话已复制 URL 后，再与 `saved.content` / `saved.attachments` 比对，确保相同 `operationId` 重试幂等返回原回执，不误报 `409 Agent publication identity conflict`。
  4. `personal-actions.ts:prepareChecked` 在对交互卡片做 `patch` 预解码图片前，先通过 `mergeStatements` 合并原卡片 `source` 与 `patch`，再对合并后的完整源码解码与冻结图片快照，消除 `409 attachment_content_review_unavailable`。

### 5. **消除队列队头阻塞、多 Agent 群回执误覆盖、跨 owner 观察与 `resolve_target` 缺口**
- **`RelayDelivery.drain` 无队头阻塞**：抽取共享准入函数 `canDeliverRelay(db, task, payload)` 供 `messaging.relayEligible` 与 `gateway.send` 共用（对非 revocation 的 `relay.message` 统一要求 `canAgentAccessConversation(db, profile, conversation)`）。当 `team` PA 切换 `owner_only` 残留外部群 `task_context` relay 时，`relayEligible` 直接返回 `false` 并由 `drain` 取消结算继续推进队列，永不 `break` 阻塞节点。
- **多 Agent 群回执汇总（修复 Global Agent `accepted`/`sent` 语义）**：在 `gateway.ts` `node.delivery_receipt` 中，更新单条 `relay_tasks` 后查询该 `message_id` 下所有 `status != 'cancelled'` 的 `relay_tasks`：
  - 若仍存在 `receipt_status IS NULL`（尚未收到任何节点回执）的任务，保持 `messages.delivery_status = 'pending'`；
  - 若所有未取消任务均满足 `receipt_status IS NOT NULL`（包含 Global Agent 正常终态 `'accepted'`/`'sent'` 以及 Single-Thread `'completed'`），只要存在 `status = 'failed'` 即置 `'failed'`，否则置 `'completed'`（且后续其他节点补报 `'sent'`/`'completed'` 不得将已汇总的 `'failed'` 覆写回 `'completed'`）。
- **`conversation-access.ts:observerOwners`**：双 Agent 私聊在 `company:default` 中时，改用 `p.space_id === space || space === 'personal:' + p.owner_id || (space === 'company:default' && canAccessSpace(ownerAccount(db, p.owner_id), space))` 判定，既恢复开启个人空间后的双方活跃公司主人只读观察，又不误放非活跃公司成员。
- **PA `resolve_target` 只读/写入分离与去歧义**：
  - `conversation.query(action: 'resolve_target')` 支持可选布尔字段 `create?: boolean`（默认 `false`）：读查询一律只读不建会话；仅 `PersonalAssistant.resolve()` 在 `send()` 写路径显式传入 `create: true` 触发首次建私聊（覆盖同主人助手及 `team` PA 首次联系同公司同事/同事 `team` 助手）；
  - 当同目标同时命中主人私聊（observer）与 PA 自身参与的私聊时，在 `matches.length > 1` 时优先筛选 PA 自身为成员的会话（`conversationAccess(db, r.id, readerId)?.is_member`），消除返回 `null` 报错；
  - `messaging.ts:resolveTarget` 禁止自己与自己建私聊（`u.id === a.id` 返回 422）、新建私聊包裹 `transaction`、单 Agent 私聊补写 `config_agent_id` / `config_profile_version` 并发送 `this.membership(id, [a.id, u.id])`。
- **其余确认缺陷**：`work.ts:read_messages`（第 596 行）保留仅有 `task_cards` 的消息并在 `projectItem` 中投影 `task_cards`；`event-sources.ts:1173` 改 `publish: false` 消除双广播。

### 6. **在 `scripts/contract-inventory` 新增 2 条 L2 静态守卫**
- 新增 `scripts/contract-inventory/im-invariants.ts` 并接入 `scripts/contract-inventory/index.ts`：
  1. 扫描 `apps/im-server/src/*.ts`，禁止在白名单（`message-records.ts`、`messaging.ts`、`conversation-actions.ts` fork、`task-context-access.ts` revocation、`evaluation.ts` 评测夹具）之外出现 `INSERT INTO messages` 或 `INSERT INTO relay_tasks`；
  2. 扫描 `apps/im-server/src/*.ts`，禁止除 `message-input.ts` 常量定义处外在附件数量校验里硬编码 `.length > 5`（强制复用 `MAX_MESSAGE_ATTACHMENTS`）。

## 接口与数据流

- **IM → Node `sourceFacts` / `admitSource`**：新增服务端权威布尔事实 `trusted_owner_only_agent_sender?: boolean`（仅在纯主人私有域且发送者为当前非 stale 同主人 `owner_only` 助手时为 `true`，缺省 `false`），向后兼容旧节点。
- **`conversation.query(action: 'resolve_target')`**：新增可选参数 `create?: boolean`（默认 `false`，`packages/product-contracts/src/im-gateway-inputs.ts` 中 `conversationQueryInput` 非 strict 或同步声明为可选布尔字段，不改变任何客户端 HTTP/WS 契约）。
- **IM 内部门面 `Messaging.dispatchMessageRelays(message, options)`**：在调用方事务内统一计算接收 Agent 与入队 `relay_tasks`，返回新建的 relay 列表供事务提交后 `deliverRelays` 触发。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `platform-exempt` | 不改动对外 HTTP/WS 协议结构与前端代码；Web 现有消息/附件/观察者列表直接受益于服务端修补（`observerOwners`、防重复广播、正确 `delivery_status`）。 |
| `Desktop (macOS)` | `platform-exempt` | 仅宿主壳层与共享 WebView，无原生宿主 IPC/协议改动。 |
| `Desktop (Windows)` | `platform-exempt` | 同 macOS，无 Windows 宿主改动。 |
| `iOS` | `platform-exempt` | 无 iOS 协议字段或客户端渲染改动；既有结构化附件与会话列表模型自动兼容服务端行为修正。 |
| `Node (macOS / Windows / Linux)` | `shared` | 节点侧改动全部位于三平台共享包 `packages/personal-assistant/src/`（`global-agent.ts`、`personal-assistant.ts`），无 `apps/node/` 平台专有改动，由 `pnpm test` 覆盖。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 代码与契约审查（单组独立审查） | 1) 消息写入/中继/附件统一门面是否闭合、无事务竞态或幂等回归；2) SQLite 触发器/视图迁移顺序是否幂等且保留主人外部 1:1 影子私聊；3) PA 纯主人私有域逐消息发送者校验与三路径 fail-closed 是否严守安全边界；4) 静态守卫与 delta-spec 是否与代码一致 | `change-code-review`（Stage 4 独立审查） | 独立阅读最终 git diff、受影响模块、delta-spec，并核验 `pnpm build`、`pnpm typecheck`、`pnpm inventory:contracts`、全量受影响 `vitest`、`python3 scripts/docs_check.py` 与 `python3 scripts/check_platform_parity.py` 结果 |

## 契约层增量 (delta-spec)

- `docs/specs/im/gateway-relay.md`: `docs/changes/refactor-919-messaging-delivery-pipeline-unification/specs/im/gateway-relay.md`（完整保留既有 4 条 Scenario，补充双 Agent 私聊流式回复与按会话 ID 回复中继、群聊纯附件中继、多 Agent 群回执汇总及 `RelayDelivery.drain` 无队头阻塞）
- `docs/specs/im/conversations-messages.md`: `docs/changes/refactor-919-messaging-delivery-pipeline-unification/specs/im/conversations-messages.md`（完整保留既有 Scenario，补充 Agent 与 PA 跨会话转发原生 IM 附件授权与幂等重试、开启个人空间的跨 owner 双 Agent 私聊双方观察）
- `docs/specs/im/personal-agent.md`: `docs/changes/refactor-919-messaging-delivery-pipeline-unification/specs/im/personal-agent.md`（完整保留既有 Scenario，补充 PA 观察仅消费非 `running` 终态并覆盖主人参与的群话题、以及 `owner_direct` 区分本人绑定影子私聊与外部同事影子私聊）
- `docs/specs/im/task-graphs.md`: `docs/changes/refactor-919-messaging-delivery-pipeline-unification/specs/im/task-graphs.md`（完整保留既有 Scenario，补充 `read_messages` 保留并投影仅含 `task_cards` 的消息）
- `docs/specs/gateway/personal-agent.md`: `docs/changes/refactor-919-messaging-delivery-pipeline-unification/specs/gateway/personal-agent.md`（完整保留既有 Scenario，更新 `披露审核实际消费待发图片与可审阅文本附件` 与 `未关注的话题不进入 PA 的十分钟观察批` 两条 Requirement）

## 风险与回退

- **风险 1**：既有测试对 `relay_tasks.idempotency_key` 格式（如 `agent-dm:<mid>:<aid>`、`agent-reply:<mid>:<aid>`）或 `gateway.groupReply` 桩调用有依赖。
  - **缓解**：统一门面支持显式 `keyPrefix` 保留稳定幂等键语义，并保留 `gateway.groupReply` 为薄转发壳，全量跑通 `apps/im-server/tests/` 验证。
- **风险 2**：`db.ts` 存量库刷新触发器/视图后，确认旧库测试与新内存库测试均运行到最新定义。
  - **缓解**：`schema.sql` 与 `db.ts` 的 `migrate("messaging-pipeline-views-triggers-v1", ...)` 保持 SQL 完全一致，且运行在 `owner-direct-wechat-view-v1` 之后。
- **回退**：无破坏性表列变更，可随时 `git revert`。

## 一次性部署迁移

无（触发器与视图由 `db.ts` 启动时幂等刷新，无需人工/部署代理执行一次性数据迁移）。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻服务（纯服务端/节点代码与自动化测试验证） | — | — | — |

**Review 驱动方式**：在独立 worktree 执行 `pnpm build && pnpm typecheck && pnpm inventory:contracts && pnpm exec vitest run apps/im-server/tests/ packages/personal-assistant/tests/ && python3 scripts/docs_check.py && python3 scripts/check_platform_parity.py --head-ref unit/refactor-919-messaging-delivery-pipeline-unification --base-ref origin/develop`，重点复核新增定向回归测试与静态检查输出。

**验收前置**：无（全部验证使用隔离内存/临时目录 SQLite 与确定性桩运行时，不依赖外部账号或真 LLM）。

## Milestones

| ID | 依赖 | 并行组 | 文件范围 | 退出标准 |
|---|---|---|---|---|
| `M1` | — | A | `apps/im-server/src/*`, `packages/personal-assistant/src/global-agent.ts`, `packages/personal-assistant/src/personal-assistant.ts`, `scripts/contract-inventory/*`, `apps/im-server/tests/*`, `packages/personal-assistant/tests/*` | `[reviewer]` 满足 `motivation.md` 全部用户侧验收 Scenario（双 Agent 双向私聊含流式回复、PA 观察终态与主人群话题、纯主人私有域逐消息核验入站直通与外部三路径 fail-closed、跨会话原生附件转发与重试幂等、PA 首次建私聊与读查询无副作用、队列无队头阻塞、跨 owner 个人空间观察、外部同事影子非 `owner_direct` 且本人绑定影子保持、纯任务卡片读取、单次广播与多 Agent 群回执汇总）。<br>`[worker]` 完成统一投递门面与静态守卫，补齐定向回归测试，`pnpm build`、`pnpm typecheck`、`pnpm inventory:contracts`、受影响全量 `vitest`、`python3 scripts/docs_check.py` 及 `python3 scripts/check_platform_parity.py` 全绿。 |
