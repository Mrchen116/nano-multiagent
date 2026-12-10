# feat-926: Agent 运行健康态、明确归属的失败反馈与协作 Agent 异常回执 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- **`packages/product-contracts/src/`**：共享失败分类与健康状态类型（新增 `agent-health.ts`），扩展 `im-gateway-inputs.ts`（`agent.health.report`）、`im-gateway-results.ts`（`pa.action.prepare` / `pa.action.commit` 可选 `recipient_status` 与 `recipient_health_category`）、`im-chat-frames.ts`（`agent.health.report` ACK、`node.delivery_receipt` 可选结构化失败字段与 `ChatPublicationReceipt` 的 `recipient_status`/`recipient_health_category`）、`im-user-events.ts`（`agent.status_changed` 附带可选 `health`）、`im-chat-http.ts` / `im-control-catalog.ts` / `im-work-http.ts` / `im-http-routes.ts`（`agent_processing_failed` system notice、`health` 字段、`retry-processing` HTTP 端点），同步重新生成 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`。
- **`packages/personal-assistant/src/`**：`global-agent.ts`、`inbox.ts`、`personal-assistant.ts`、`tool-references.ts` —— 在 `turn/end` 排除 `/stop` 与中断后分类模型/运行失败、持久化并在断线重连后可靠上报 `agent.health.report`（成功恢复 `healthy`，失败上报 `degraded`）、处理首调用即失败的 `inbox_notifications` 反查、在 `node.delivery_receipt(failed)` 携带结构化失败元数据、通过事务级 `InboxStore.admitRetry` 幂等重放重试中继、在普通与 PA `send_message` 工具结果中透出 `recipient_status`，并把收到的 `agent_processing_failed` 系统通知豁免安全审核、以含短 `source_message_id` 与防循环指引的结构化内容呈现给发送方 Agent；同步核对 `packages/personal-assistant/assets/skills/nanoassistant-docs/`。
- **`apps/im-server/src/`**：`schema.sql` / `db.ts`（新增 `agent_health`、`agent_failure_bounces`、`agent_failure_notices` 持久表）、`gateway.ts`（接收 `agent.health.report` 与全局 `node.delivery_receipt(failed|completed)`、扩展 `agent.status_changed` 受众到全部有权协作成员、在 `scopeFrameForRecipient` 与 `replay()` 按 `viewer.owner_id === agent.owner_id` 逐连接裁剪 `health` 与 `system_notice`）、`collaboration.ts`（`reconcileMessageDeliveryStatus` 排除已转交 `agent_processing_failed` 的全局中继及重试中继）、`messaging.ts`（`publishAgent` 返回 `recipient_status`、`conversation()` 裁剪 `last_message_system_notice`、`dispatchMessageRelays` 与 `deliveryFacts` 支持仅向 `notify_agent_id` 投递脱敏失败回执且强制 `addressed_to_agent: true`、新增幂等 `retryFailedProcessing`）、`personal-actions.ts`（`preparePureOwnerPrivate` 与 `commit` 透出 `recipient_status`）、`personal-agent.ts`（对 `notify_agent_id === b.agent_id` 的宿主 `agent_processing_failed` 退信标记宿主可信）、`message-records.ts`（`senderView` 裁剪 `system_notice`，`messages.content` 仅存严格脱敏文案）、`contacts.ts` / `control-routes.ts` / `work.ts` / `work-summaries.ts` / `server.ts`。
- **`src/IM/frontend/src/`**（Web 与 Desktop 共享）：`features/chat/components/avatar.tsx` + `styles/global.css`（三态状态圆点 `online / degraded / offline` 与单一纯函数 `resolveAgentPresenceStatus`）、`features/chat/components/conversation-sidebar.tsx` / `person-popover.tsx` / `new-chat-modal.tsx` / `new-group-modal.tsx` / `features/settings/agents/{agent-row.tsx,agent-profile-page.tsx,agent-detail-page.tsx}`（统一三态圆点）、`features/chat/components/message-pane.tsx`（单聊与 `AI 协作` 顶栏下方异常横幅 + `agent_processing_failed` 结构化提示卡及重试/跳转/展开详情）、`features/chat/system-notice.ts` / `features/chat/components/conversation-preview.ts` / `i18n/{zh,en}.json`、`features/chat/chat-workspace-page.tsx` / `features/settings/agents/agent-status-ws-consumer.ts`（实时更新 `health`，仅在 `node_status` 变化时重置设置页 `detail-state`）。
- **`src/IM/ios/NanoIM/`**：`Features/Chat/ChatModels.swift`、`Features/Chat/ChatAPI.swift`、`Features/Chat/ChatStore.swift`、`UI/AssistantPortrait.swift`（`AvatarView` 三态圆点）、`Client/ContactDirectoryPages.swift`（`.crewdenContactStatus` 携带 `health` 缓存）、`Features/Chat/ChatListView.swift`（单聊与 PA 置顶行消费状态缓存显示三态圆点，`PairAvatar` 保持无圆点）、`Features/Chat/NewChatView.swift`、`Features/Chat/ConversationView.swift`（单聊与 `AI 协作` 顶栏异常横幅及 Owner 原生跳转 `AgentConfigView`）、`Features/Chat/ChatMessageView.swift`（本地化 `agent_processing_failed` 卡片与 Owner 重试）。

### 既有约束

- 严格遵守 `AGENTS.md` 包边界：`apps/im-server` 与前端只依赖 `@nano/product-contracts`，不 import DSH 或 PA；PA 仅通过 `@nano/channels` / `@nano/product-contracts` 与 IM 通信。
- 隐私与权限边界（`docs/specs/im/auth-tenancy.md`）：Owner 判定统一使用 `viewer.owner_id === agent.owner_id`（兼容 `users.owner_id !== users.id` 安装形态，见 `contacts.ts:30`）。非管理者与跨 Agent 不得在任何 HTTP 响应、WS 推送、断线重放、搜索结果或退信载荷中获得 `failed_model`、`turn_id`、`detail`、上游报错原文或无权访问的配置/Work 链接——必须在 IM 服务端投影阶段完成裁剪，且 `messages.content` 仅存严格脱敏文案。
- 向后兼容既有 `status: 'online' | 'offline'` 语义：节点连接态字段保持原值，运行健康态通过新增 `health` 字段表达，避免破坏既有节点连接判断与离线逻辑。
- `single_thread` 既有失败气泡与既有 `model_fallbacks` 自动备用切换行为保持不变；`PairAvatar` 遵循 `docs/specs/im/ios-client.md:34` 与 `avatar.tsx:259` 现有契约，不叠加状态圆点。

### 可复用能力

- **`messages.system_notice_json` 持久通道**：复用现有 `messages` 表与 `system_notice_json`、`message.created` / `message.reconciled` 实时事件流，不新建平行的失败消息表（保留未读数、历史分页、刷新与跨端一致性）。
- **`agent.status_changed` WS 事件**：复用既有实时事件类型，扩展可选 `health` 载荷并放宽广播受众至对该 Agent 有可见/协作资格的连接，Web/Desktop/iOS 现有订阅点增量更新缓存。
- **`model_fallbacks`、`ModelRunProjection` 与 `work-projection.ts:64`**：`global-agent.ts` 在 `turn/end` 已能区分 `completed`、`['cancelled','aborted','interrupted']` 与真实失败，直接复用该结构判断本轮是否真实失败以及提取最后一次尝试的模型与错误。
- **`relay_tasks` 与 `InboxStore` 本地 SQLite**：复用节点本地 SQLite 持久表保存待确认的 `agent.health.report` 状态与带结构化元数据的 `relay_receipts`，断线重连后自动补报。

### 相关历史

- `bugfix-918-pa-forwarded-attachments-and-agent-dm-relay`：修复了双 Agent 私聊按 `conversation_id` 回复中继，使本场景中 `家庭健康助手 → PA` 的消息能正常送达 PA，进而暴露出 PA 模型 503 后的错误归属与静默盲区。
- `refactor-919-messaging-delivery-pipeline-unification`：统一了消息中继与 `reconcileMessageDeliveryStatus`；本设计在保留非全局/传输失败聚合语义的前提下，将全局 Agent 入站后的处理失败与发送方送达态解耦。
- `feat-718-llm-failure-visibility`（未合并历史工作树）：曾提出以 `system_notice` 承载 `global` 失败提示的思路；本 unit 基于最新 `origin/develop`（`b0f31c855`）独立设计，补齐了头像健康态、聊天顶栏横幅、PA/普通 Agent 双向同步与异步失败反馈、首调用失败覆盖以及五端对齐。

## 架构总览

```mermaid
flowchart LR
  subgraph Node["Node / GlobalAgent (packages/personal-assistant)"]
    GA["GlobalAgent turn/end"]
    CLS["classifyAgentFailure\n(product-contracts)"]
    INB["InboxStore\n(health_outbox + relay_receipts\n+ admitRetry)"]
    GA --> CLS
    GA --> INB
  end

  subgraph IM["IM Server (apps/im-server)"]
    GW["gateway.ts\nagent.health.report &\nnode.delivery_receipt"]
    DB[("SQLite:\nagent_health\nagent_failure_bounces\nagent_failure_notices\nmessages(system_notice)")]
    MSG["messaging.ts & personal-actions.ts\nrecipient_status / retryFailedProcessing\ndispatchMessageRelays"]
    PROJ["Server Privacy Projection\n(viewer.owner_id === agent.owner_id)"]
    GW --> DB
    GW --> MSG
    DB --> PROJ
  end

  subgraph Clients["Clients & Peer Agents"]
    WEB["Web / Desktop\n3-state Avatar + Banner +\nFailure Notice + Retry"]
    IOS["iOS Native\n3-state Avatar + Banner +\nFailure Notice + Retry"]
    PEER["Sender Agent Inbox\n(Desensitized Bounce + Short Ref)"]
  end

  INB -->|"agent.health.report\n(durable + reconnect flush)"| GW
  INB -->|"node.delivery_receipt(failed + meta)"| GW
  PROJ -->|"WS agent.status_changed\nmessage.created/reconciled + replay"| WEB
  PROJ -->|"WS + HTTP"| IOS
  MSG -->|"bounce relay\n(notify_agent_id only, addressed=true)"| PEER
  WEB -->|"POST retry-processing"| MSG
  IOS -->|"POST retry-processing"| MSG
  MSG -->|"retry relay_task"| INB
```

**Before**：节点在线即绿点；全局 Agent 模型失败后回写发送方消息为 `failed`，原始错误只埋在 Work，发件 Agent（含 PA 与普通 Agent）毫无感知，且无重试闭环。  
**After**：`GlobalAgent` 在排除 `/stop` 与中断后可靠上报结构化健康态与失败分类；IM 持久维护 `agent_health` 与带主语的 `agent_processing_failed` 系统提示（不把发送方消息倒退标红），服务端按 Owner 归属逐连接裁剪后推给全部有权成员的 Web/Desktop/iOS，同时对普通与 PA 发送通路透出对端即时状态、向发件 Agent 单向回流脱敏通知，并提供管理者幂等「重试处理」闭环。

## 关键决策

### 1. 健康态通过新增 `health` 字段叠加在既有 `status` 之上，不改写节点连接态枚举
**结论**：contacts、agents、`agent.status_changed` 与 `work.activity` 保持 `status: 'online' | 'offline'` 不变，新增可选 `health: AgentHealthSummary | null`；客户端统一通过单一纯函数 `resolveAgentPresenceStatus(nodeStatus, health)` 按 `offline > degraded > online` 渲染三态圆点。
- **理由**：现有前后端大量连接检测、重连逻辑与单测依赖 `status === 'online'` 判断节点是否连通；新增 `health` 保持 100% 向后兼容，同时避免 `agent-status-ws-consumer.ts` 将健康态变化误判为节点断连。
- **设置页 WS 保护**：`agent-status-ws-consumer.ts` 收到 `agent.status_changed` 时，**仅当 `node_status`（`status` 字段）相对缓存实际发生变化时**才重置 `detail-state`（`ready/liveCapabilities`）并触发重拉；若仅 `health` 变化，只原地 patch 缓存中的 `health`，确保管理者在设置页切换模型时不被打断或重置表单。
- **拒绝备选**：把 `status` 枚举直接改成 `'online' | 'degraded' | 'offline'`，会破坏既有节点离线/在线连接判断与外部渠道逻辑。

### 2. 全局 Agent 入站处理失败（排除 `/stop` 与中断）不再标红发送方原消息，改为持久 `agent_processing_failed` 系统提示
**结论**：
- **`/stop` 与中断显式排除**：`global-agent.ts` 在 `turn/end` 核对终态 `kind`：
  - `completed`（含 `run.switched` 备用模型成功）→ 上报 `agent.health.report(state: 'healthy')`，对消耗输入发 `completed` 回执；
  - `cancelled` / `aborted` / `interrupted`（如用户 `/stop` 或节点重启中断）→ **不上报 `degraded`**，不发处理失败回执，不创建 `agent_processing_failed` 系统提示；
  - 其余真实错误终态（模型/鉴权/限流/上下文/网络/执行失败）→ 通过 `classifyAgentFailure` 归类，持久化并上报 `agent.health.report(state: 'degraded', ...)`，并对受影响入站消息发携带结构化失败元数据的 `node.delivery_receipt(failed)`。
- **首调用即失败（`inbox(read)` 之前崩）的确定性关联**：当一轮以 `inbox` 唤醒启动（`turn/start` 关联的 `user/message` 满足 `source.channel === 'inbox'`）但在首次调用 `inbox(read)` 前就失败（`completedInputs` 为空）时，`global-agent.ts` 通过本次唤醒的 `source.messageId` 反查本地 `inbox_notifications(id -> seqs)` 中仍处于 `consumed=0` 且尚未为本次 `turn` 结算失败回执的 `inbox` 行，对其关联的 `relay_receipts` 写入带故障元数据的失败回执（通过 `inbox_failure_reported(seq, turn_id)` 或 `relay_receipts` 状态防重，不向后续无关轮次重复报错），同时**保留原 `inbox` 行 `consumed=0`**（供恢复或重试时正常读取）。
- **IM 侧不倒退标红原消息与 `reconcileMessageDeliveryStatus` 排除规则**：
  - `gateway.ts` 收到 `node.delivery_receipt(failed)` 时，若目标 Agent 的 `work_mode === 'global'`：
    1. 更新 `relay_tasks`（`status='failed'`, `receipt_status='failed'`, `receipt_detail=...`）并更新 `agent_health`；
    2. 若该 `relay_task_id` 匹配某条 `agent_failure_notices.active_retry_relay_id`（即重试中继再次失败），**原地更新**该原通知的 `system_notice_json`（`retry_state='failed'`、最新 `failure_category`/`failed_model`/`turn_id`/`detail`/`failed_at`）、清空 `active_retry_relay_id` 并广播 `message.reconciled`——**绝不新建第二条通知**；
    3. 否则按 `relay_task_id` 幂等插入一条 `agent_failure_notices` 与 `messages`（`sender_type='system'`、`system_notice_json.kind='agent_processing_failed'`、`thread_root_id` 继承原消息、`content` 仅存严格脱敏文案），并广播 `message.created`；
  - `collaboration.ts::reconcileMessageDeliveryStatus(db, messageId)`：在聚合 `relay_tasks WHERE message_id=? AND status!='cancelled'` 时，**将已对应 `agent_failure_notices`（含初始 `relay_task_id` 或 `active_retry_relay_id` / `idempotency_key LIKE 'retry:%'`）的全局 Agent 处理失败中继视作“已投递到全局 Inbox”**，不因此把原消息的 `messages.delivery_status` 翻为 `failed`（原消息保持 `completed`，若仍为 `pending` 且全部有效中继已回报则推进为 `completed`）。非全局（`single_thread`）或无对应失败通知的底层中继失败仍保持原聚合逻辑。

### 3. 服务端单一投影函数统一执行 Owner vs 非 Owner 与跨 Agent 隐私裁剪，并扩展 `agent.status_changed` 受众
**结论**：在 `apps/im-server/src/` 集中实现 3 个服务端投影纯函数，Owner 判定统一使用 `viewer.owner_id === agent.owner_id`：
- `projectAgentHealthForViewer(health, isOwner)`：Owner 返回完整 `AgentHealthSummary`；非 Owner 仅返回 `{ state, failure_category, consecutive_failures, last_failure_at }`，**剥离 `failed_model`、`last_failure_turn_id`、`detail`**。
- `projectFailureNoticeForViewer(notice, isOwner)`：Owner 返回完整通知字段并附 `can_retry: true`；非 Owner 剥离 `failed_model`、`turn_id`、`detail`、`notify_agent_id`，并设 `can_retry: false`。
- `projectFailureNoticeForPeerAgent(notice)`：仅保留 `{ kind, agent_id, agent_display_name, source_message_id, failure_category, failed_at }`，剥离 `failed_model`、`turn_id`、`detail`、`retry_state`、`notify_agent_id`。
- **全部服务端出口无遗漏接入**：
  1. `gateway.ts::publishNodeStatus` 与新增 `publishAgentHealth`：广播 `agent.status_changed` 给**所有当前已连接且对该 Agent 具备可见/协作资格的人类用户**（复用 `contacts.ts` 的可见性判定：`owner_id` 匹配或 `canCollaborateWithAgent`），不再局限于 `[connection.owner_id]`；
  2. `gateway.ts::scopeFrameForRecipient`（同时覆盖实时 `broadcast()` 与断线 `replay()`）：对 `agent.status_changed` 按接收连接裁剪 `health`，对 `message.created` / `message.reconciled` 按接收连接裁剪 `system_notice`；断线 `replay()` 同步向有可见资格的客户端补发当前处于 `degraded` 态 Agent 的脱敏/完整 `agent.status_changed`；
  3. `message-records.ts::senderView`（覆盖 `listMessages`、`getMessageDetail`、`messageContext`、`thread`）与 `messaging.ts::conversation()`（覆盖 `last_message_system_notice`）；
  4. `contacts.ts`、`control-routes.ts`（`GET /im/v1/agents`）、`work.ts`（`work/activity` 可选 `health`）；
  5. `messages.content` 永远只写严格脱敏的人话摘要（如 `"Personal Agent 未能完成处理：模型服务暂时不可用"`，**不含模型名、provider URL 或原始错误**），确保 FTS 搜索（`messages_fts`）与侧栏 `last_message_preview` 天然无隐私泄露；
  6. `messaging.ts::dispatchMessageRelays`：对 `agent_processing_failed` 序列化进 `relay_tasks.payload_json` 的 `message.system_notice` 使用 `projectFailureNoticeForPeerAgent`。

### 4. PA 与普通 Agent 双向协作闭合（同步状态 + 单向防循环退信 + 群/话题穿透 + 模型可见投影）
**结论**：
- **同步 `recipient_status` 覆盖普通 Agent 与 PA 两条发送通路**：
  - `messaging.ts::publishAgent`（普通 Agent）与 `personal-actions.ts`（PA 的 `preparePureOwnerPrivate` 与 `commit`）共用同一个辅助函数 `resolveRecipientDeliveryStatus(db, conversationId, senderAgentId, targetKind, mentionedAgentIds, replyToAgentId)`：
    - **1:1 Agent 私聊**：取对端 Agent 的实时节点连接态与 `agent_health`：节点离线 → `recipient_status: 'offline_queued'`；节点在线且 `health.state === 'degraded'` → `recipient_status: 'degraded'`, `recipient_health_category: health.failure_category`；正常在线且健康 → **省略这两个字段**（零额外 token）。
    - **群聊**：仅当消息通过 `@mention` 或 `reply_to` 明确指向单个目标 Agent（且该目标 Agent 离线或处于 `degraded` 态）时返回同样的 `recipient_status` / `recipient_health_category`；若指向多个 Agent 且存在离线/异常成员，返回精简数组 `unavailable_recipients: Array<{ agent_id, display_name, status: 'offline_queued' | 'degraded', failure_category? }>`；普通无定向群发言或所有目标均健康在线时省略，不引入噪音。
  - `im-gateway-results.ts` 与 `personal-assistant.ts` 将上述可选字段原样透传至 `send_message` 工具返回体。
- **异步退信的单向投递、群/话题穿透与 PA 宿主可信放行**：
  - `agent_processing_failed` 仅当原消息发送方为另一 Agent（`senderAgentId !== failedAgentId`）时设置 `notify_agent_id = senderAgentId`。
  - `messaging.ts::dispatchMessageRelays` 对 `agent_processing_failed`：
    - 仅允许投递给 `a.agent_id === notify_agent_id`（**永不投递给 `failed_agent_id` 或其他旁观 Agent**）；
    - 绕过群/话题 `@mention` 过滤（等价于 `taskAttention` 白名单），并在 `deliveryFacts` 中对该退信强制设置 `addressed_to_agent: true`（避免群聊被归入 10 分钟低优背景队列或被话题过滤丢弃）；
    - 以 `agent_failure_bounces(conversation_id, failed_agent_id, notify_agent_id, health_epoch)` 主键保证同一次未恢复故障期内至多向该发送方 Agent 投递一次退信。
  - **PA 宿主可信放行**：`personal-agent.ts` 的 `messageAllowed` / `sourceFacts` 放行 `system_notice.kind === 'agent_processing_failed'` 且 `notify_agent_id === binding.agent_id` 的系统退信，并标记 `personal_trusted_system_notice: true`；`packages/personal-assistant/src/personal-assistant.ts::isTrustedPersonalInput` 信任该标记，使其直接进入 PA 收件箱而不被送入 LLM 安全审核。
- **发送方 Agent 的模型可见投影（`InboxStore.read` + `tool-references.ts`）**：
  - `InboxStore.read()` 在输出 `system_notice.kind === 'agent_processing_failed'` 的消息时，附带精简结构化字段 `system_notice: { kind: 'agent_processing_failed', agent_display_name, source_message_id, failure_category, failed_at }`，其中 `source_message_id` 经 `toolReferences.messageRef` 映射为统一短引用（`m_xxxxxx`），正文明确携带防循环约束：「`<agent_display_name>` 未能完成对原消息的处理（原因：`<脱敏分类>`）。请勿自动循环重发，可先同步给相关用户并等待恢复。」

### 5. `InboxStore.admitRetry` 事务级重试与 IM 原地收敛状态机
**结论**：
- **IM 端**：`POST /im/v1/conversations/:conversation_id/messages/:message_id/retry-processing`：
  1. 校验调用者为 `agent_failure_notices.failed_agent_id` 的 Owner（`viewer.owner_id === agent.owner_id`），否则返回 `403`。
  2. 在事务内检查当前 `system_notice.retry_state`：
     - 若为 `'retrying'` 或 `'recovered'`：幂等返回 `200` 及当前（按 Owner 投影的）消息，不建新 relay。
     - 若为 `'failed'`：将 `retry_count = retry_count + 1`、`retry_state = 'retrying'`，以 `idempotency_key = "retry:<noticeMessageId>:<retryCount>"` 构造新的 `relay_task`（携带原 `source_message_id` 的完整原消息快照与 `metadata.retry_notice_message_id = noticeMessageId`），写入 `agent_failure_notices.active_retry_relay_id = newRelayTaskId`，广播 `message.reconciled` 并立即 `deliverRelays`。
  3. 当节点随后回报 `active_retry_relay_id` 的 `node.delivery_receipt`:
     - `completed` → 更新原通知 `retry_state = 'recovered'`、清空 `active_retry_relay_id`、广播 `message.reconciled`；
     - `failed` → 原地更新原通知 `retry_state = 'failed'` 与最新故障元数据、清空 `active_retry_relay_id`、广播 `message.reconciled`。
- **Node 端（`InboxStore.admitRetry` 事务清单）**：
  当 `GlobalAgent` 收到带 `metadata.retry_notice_message_id` 的 `relay.message` 时，走 `inbox.admitRetry(input)`（替代普通 `acceptRelay` 的冲突校验）：
  1. 校验 `coreIdentity`（同一 `agent_id`、`conversation_id`、`message.id`）一致；
  2. 若已有 `inbox` 行（seq）：将 `consumed = 0`、`payload` 更新为当前重试 `input`（持有新 `relay_task_id` 与 `retry_notice_message_id`）；清除该 `seq` 对应的旧 `fragments`、`ingestions`、`receipts` 以及引用该 `seq` 的旧 `reads`/`query_reads`/`snapshots` 缓存，确保 `inbox.read()` 可完整重新读取，且 `completedInputs(session, turn)` 在重试轮结束时能结算到新的 `retry_relay_id`；
  3. 以新递增 `ord`（大于当前 `wakes.watermark`）重设 `inbox_schedule(notified = 0, due_at = 0)`，确保主会话立即被唤醒；
  4. 向 `relay_receipts` 独立插入 `(id = input.relay_task_id, agent_id, message_id, input, status = 'accepted', confirmed = 0, read_pending = 0)`，**绝不从同 `message_id` 的历史行继承旧 `'failed'` 状态**；同时在 `settleRelay` 中对带有 `retry_notice_message_id` 的中继仅按 `id = input.relay_task_id` 精确结算，不影响历史已终结行。

### 6. `agent.health.report` 持久补报契约与跨端交互/布局约定
- **`agent.health.report` 协议与断线恢复**：
  - `gatewayInputs['agent.health.report']`：`{ agent_id, state: 'healthy' | 'degraded', failure_category?, failed_model?, turn_id?, detail?, occurred_at? }`；
  - `gatewayResults['agent.health.report']`：`{ agent_id, state: 'healthy' | 'degraded' }`（满足 `im-chat-frames.ts:71` `CompleteOperations` 编译期配对校验）；
  - IM 鉴权校验 `this.requireAgent(connection, p.agent_id)`（归属当前已注册 node）；
  - Node 侧 `InboxStore` 新增本地表 `agent_health_outbox(agent_id PRIMARY KEY, payload TEXT, confirmed INTEGER DEFAULT 0)`：每次 `turn/end` 先本地落盘最新健康态再发帧，收到 ACK 置 `confirmed = 1`；Gateway 断线重连 `ready` 后自动补发所有 `confirmed = 0` 的健康态（与 `relay_receipts` 同一可靠投递模式，不 fire-and-forget 丢失）。
- **跨端交互与布局约定（Web / Desktop / iOS）**：
  - **三态头像圆点适用范围**：仅用于单实体头像（侧栏单聊行、PA 置顶行、联系人/同事卡片、新建会话/新建群聊选择器、设置页 Agent 列表/详情、单聊顶栏）。`AI 协作`（`Agent ↔ Agent`）与双人只读观察私聊的 `PairAvatar` 严格遵守既有契约（`docs/specs/im/ios-client.md:34`、`avatar.tsx:259`），**不叠加状态圆点**，异常通过顶栏横幅呈现。
  - **聊天顶栏异常横幅**：
    - 适用会话：**`direct-agent` 单聊** 与 **`agent-network`（`AI 协作`）会话**（普通多人群聊不弹顶栏横幅，避免大群噪音，群内通过时间线 `agent_processing_failed` 系统提示表达）。
    - 多异常合并：`AI 协作` 若双方 Agent 同时处于 `degraded` 态，横幅逐条紧凑列出每个异常 Agent 及各自对应操作。
    - 排布层级：位于 `chat-pane-header` 正下方、位于 `chat-observer-notice` / `writeBlockedNotice` 之前，单行/窄屏可折行紧凑布局，不挤压消息正文区域。
  - **iOS 状态数据源与原生导航**：
    - 扩展 `ContactDirectoryPages` / 共享 `AgentPresenceStore`（订阅 `.crewdenContactStatus` 并解析 `agent.status_changed` 携带的 `health`），供 `ChatListView`（含 PA 置顶行与单聊行）、`NewChatView` 与 `ConversationView` 统一读取三态圆点与横幅数据；
    - iOS 顶栏横幅与 `agent_processing_failed` 卡片的 Owner 快捷入口原生导航至 `AgentConfigView(client: client, agentID: agentId, personal: isPersonal)`，并支持卡片内一键触发 `POST .../retry-processing` 与展开详情。

## 接口与数据流

### 1. 失败分类契约（`packages/product-contracts/src/agent-health.ts`）

```ts
export const AGENT_FAILURE_CATEGORIES = [
  'model_unavailable',
  'auth_failed',
  'rate_limited',
  'context_overflow',
  'network_error',
  'execution_failed',
] as const;
export type AgentFailureCategory = (typeof AGENT_FAILURE_CATEGORIES)[number];

export interface AgentHealthSummary {
  state: 'healthy' | 'degraded';
  failure_category?: AgentFailureCategory | null;
  failed_model?: string | null;
  consecutive_failures?: number;
  last_failure_at?: string | null;
  last_failure_turn_id?: string | null;
  detail?: string | null;
}
```

分类规则（纯函数 `classifyAgentFailure`，使用词边界/状态码模式防止普通数字误命中）：
- 鉴权：`\b(401|403)\b` 或 `invalid[_\s-]?api[_\s-]?key|unauthorized|authentication|invalid[_\s-]?credential|permission[_\s-]?denied|密钥|鉴权|认证失败` → `auth_failed`
- 限流/额度：`\b(429|402)\b` 或 `rate[_\s-]?limit|too many requests|insufficient[_\s-]?(quota|balance)|quota|billing|欠费|额度|限流` → `rate_limited`
- 上下文超限：`context[_\s-]?(length|window|overflow)|maximum context|prompt is too long|too many tokens|上下文.*(超限|过长|溢出)` → `context_overflow`
- 上游不可用：`\b(500|502|503|504|529)\b` 或 `no available accounts|overloaded|service unavailable|bad gateway|server[_\s-]?error|上游.*不可用|无可用账号` → `model_unavailable`
- 网络/超时：`econnrefused|etimedout|enotfound|econnreset|fetch failed|socket hang up|timed?\s*out|network error|连接超时|网络错误` → `network_error`
- 其余 → `execution_failed`

### 2. 数据库持久表（`apps/im-server/src/schema.sql`）

- `agent_health(agent_id PRIMARY KEY, state, health_epoch, failure_category, failed_model, consecutive_failures, last_failure_at, last_failure_turn_id, detail, updated_at)`
- `agent_failure_bounces(conversation_id, failed_agent_id, notify_agent_id, health_epoch, notice_message_id, created_at, PRIMARY KEY (conversation_id, failed_agent_id, notify_agent_id, health_epoch))`
- `agent_failure_notices(relay_task_id PRIMARY KEY, notice_message_id, conversation_id, source_message_id, failed_agent_id, retry_count, active_retry_relay_id, created_at, updated_at)`

### 3. 主流程时序图

```mermaid
sequenceDiagram
  participant A as Sender Agent (普通或 PA)
  participant IM as IM Server
  participant B as Receiver GlobalAgent (PA / Agent)
  participant UI as Web / Desktop / iOS

  A->>IM: send_message (publishAgent 或 pa.action.prepare/commit)
  IM->>IM: persist msg + check target node & agent_health
  IM-->>A: {status:"sent", message_id, [recipient_status, recipient_health_category]}
  IM->>B: relay.message (relay_task_id)
  B-->>IM: node.delivery_receipt(accepted)
  B->>B: turn runs -> LLM 503 -> turn/end (exclude /stop & interrupted)
  B->>IM: agent.health.report(degraded, model_unavailable, model, detail) [outbox-backed]
  IM->>UI: WS agent.status_changed(health) [authorized viewers; Owner full / Non-owner safe]
  B->>IM: node.delivery_receipt(failed, failure_category, failed_model, turn_id, detail)
  IM->>IM: keep sender msg completed; upsert agent_processing_failed notice (content desensitized)
  IM->>UI: WS message.created (Owner: full + can_retry; Non-owner: desensitized)
  IM->>A: relay.message (desensitized bounce, addressed=true, once/health_epoch, NEVER to B)

  Note over UI: Owner fixes model & clicks "重试处理"
  UI->>IM: POST /im/v1/conversations/:cid/messages/:noticeId/retry-processing
  IM->>UI: WS message.reconciled (retry_state: "retrying")
  IM->>B: relay.message (retry_notice_message_id, original message)
  B->>B: InboxStore.admitRetry -> turn runs -> completed
  B->>IM: agent.health.report(healthy)
  IM->>UI: WS agent.status_changed(health: healthy) [green dot]
  B->>IM: node.delivery_receipt(completed, retry_relay_id)
  IM->>UI: WS message.reconciled (retry_state: "recovered")
```

### 4. Agent Context 影响说明

- **Consumer**：调用 `send_message` 的普通全局 Agent 与 PA，以及收到异步 `agent_processing_failed` 系统通知的发送方 Agent。
- **Context Lifecycle**：
  - `send_message` 返回体仅在目标处于非健康在线态时附带 `recipient_status`（`'offline_queued' | 'degraded'`）及 `recipient_health_category`（群聊多目标不可用时附 `unavailable_recipients`），正常在线且健康时完全省略（零 token 膨胀）。
  - 异步退信经 `InboxStore.read()` 输出结构化 `system_notice`（含短引用 `source_message_id: "m_xxxxxx"`、`agent_display_name`、`failure_category`、`failed_at`）及防循环正文提示，在同一次故障周期内每会话至多投递 1 条，并豁免 PA 入站 LLM 安全审核。
- **内置 Skill 核对**：同步更新 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/troubleshooting.md` 与 `web-im-and-agents.md`，记录橙黄运行异常态与失败提示重试说明。

## 五端对齐矩阵

| 平台 | 处置方式 | 变更范围与验证投影 |
|---|---|---|
| `Web` | `shared` | `src/IM/frontend/src/`：三态头像圆点（单聊/联系人/新建会话/设置页，不含 `PairAvatar`）、单聊与 `AI 协作` 顶栏异常横幅、`agent_processing_failed` 系统提示卡与重试/详情交互、WS 实时更新与设置页防重置保护；由前端单测/集成测试与隔离真实 Web 验收覆盖 |
| `Desktop (macOS)` | `shared` | 主窗口 WebView 复用 `src/IM/frontend/src/` 全部界面、状态点与重试交互，无原生宿主协议变更 |
| `Desktop (Windows)` | `shared` | 同上，主窗口 WebView 复用前端实现，无 Windows 原生宿主差异 |
| `iOS` | `native-sync` | 同步重新生成 `NativeHTTPValidation.js`，更新 `ChatModels.swift`、`ChatAPI.swift`、`ChatStore.swift`、`UI/AssistantPortrait.swift`、`Client/ContactDirectoryPages.swift`、`ChatListView.swift`、`NewChatView.swift`、`ConversationView.swift`、`ChatMessageView.swift`，原生呈现三态圆点、顶栏横幅、Owner 跳转 `AgentConfigView`、本地化失败提示卡与重试；由契约产物校验与 Swift 源码/测试核对 |
| `Node (macOS / Windows / Linux)` | `shared` | 跨三系统 Node 宿主（`apps/node/src/main.ts`）直接共享装配 `@nano/personal-assistant` 与 `@nano/product-contracts` 实现健康态持久上报、结构化失败回执、事务级 `admitRetry` 与同步/异步协作反馈，无平台特定原生宿主代码变更；由跨包单测与集成测试验证 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 代码、契约与 Context 审查 | 失败分类、`/stop` 排除、首调用失败关联、持久健康态上报与恢复、全局失败不再标红原气泡、Owner/非 Owner 全路径服务端隐私裁剪、PA/普通 Agent 双向协作与防循环退信、事务级幂等重试、iOS 同步及内置文档同步是否与 `spec.md`、`design.md` 及最终 delta-specs 完全一致？ | `change-code-review` + `agent-context-review`（Stage 4） | 审查最终 diff、核心测试输出（`product-contracts`、`personal-assistant`、`im-server`、`frontend`、contract tests）、`NativeHTTPValidation.js` 同步与 `docs-check` / `check_platform_parity.py` 结果 |
| 前端体验与真实界面验收 | Web 端在侧栏、设置页、聊天顶栏（Owner vs 非 Owner）、`AI 协作` 只读会话与普通单聊中，三态头像圆点（含 `PairAvatar` 保持无圆点）、异常横幅排布层级、带主语失败提示卡、详情展开与「重试处理」闭环是否清晰易懂、无误导或挤压？ | `frontend-experience-review`（Stage 4） | 隔离工作树构建并启动真实 IM + 前端（或隔离栈真实浏览器实测），留存各关键状态截图供独立体验审查复核 |

## 契约层增量 (delta-spec)

- `gateway/routing-delivery`: `docs/specs/gateway/routing-delivery.md` — 修改 `### Requirement: agent 回复失败时即时反馈真实原因`（delta: `specs/gateway/routing-delivery.md`）
- `gateway/global-agent`: `docs/specs/gateway/global-agent.md` — 新增 `### Requirement: 全局 Agent 上报运行健康态、入站处理失败原因并消费对端不可用与失败反馈`（delta: `specs/gateway/global-agent.md`）
- `im/gateway-relay`: `docs/specs/im/gateway-relay.md` — 新增 `### Requirement: 全局 Agent 运行健康态与入站处理失败结构化系统提示及重试`（delta: `specs/im/gateway-relay.md`）
- `im/web-chat-ux`: `docs/specs/im/web-chat-ux.md` — 新增 `### Requirement: 聊天界面展示 Agent 运行异常状态点、顶栏横幅与带主语的失败提示及重试`（delta: `specs/im/web-chat-ux.md`）
- `im/ios-client`: `docs/specs/im/ios-client.md` — 新增 `### Requirement: iOS 原生客户端同步呈现 Agent 运行异常态、结构化失败提示与重试`（delta: `specs/im/ios-client.md`）

## 风险与回退

- **风险 1（旧测试断言全局 `node.delivery_receipt(failed)` 会改写 `messages.delivery_status = 'failed'`）**：在 `apps/im-server/tests/messaging-pipeline-unification.test.ts` 中明确区分 `single_thread`/传输失败聚合与 `global` 处理失败转交 `agent_processing_failed` 系统提示的新契约。
- **风险 2（`InboxStore.admitRetry` 漏清关联表导致无法重读或重复结算）**：按设计决策 #5 的 4 步事务清单完整清理 `fragments`/`ingestions`/`receipts` 及关联 `reads`/`query_reads`/`snapshots`，独立新建 `relay_receipts` 行并补齐单测覆盖“已读后失败 → 重试成功 / 二次失败 → 再次重试成功”全路径。
- **风险 3（隐私泄露或退信死循环）**：全部 HTTP/WS/Replay/FTS/Bounce 出口强制经服务端裁剪且 `messages.content` 严格脱敏；`notify_agent_id !== failed_agent_id` + 白名单定向投递 + `agent_failure_bounces(health_epoch)` 去重三层阻断。
- **回退方案**：新增 SQLite 表与可选响应字段均为纯增广变更，回退代码版本不影响既有会话数据与协议兼容性。

## 一次性部署迁移

无。新增表由 `apps/im-server` 与节点本地 `InboxStore` 启动时自动 `CREATE TABLE IF NOT EXISTS` 创建，新增字段均为向后兼容的可选字段，不涉及历史数据一次性迁移。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 IM + Web 前端（用于 Web 界面实测） | `./scripts/e2e-down.sh`（在 worktree 根执行） | `./scripts/e2e-up.sh`（在 worktree 根执行，自动构建并启动隔离端口 IM 与前端） | `curl -fsS http://127.0.0.1:<e2e-im-port>/health` 返回 200 |

**Review 驱动方式**:
1. 后端、契约、PA 与前端集成行为通过工作树内 `pnpm --filter` 对应包单元测试/集成测试、契约测试与 `scripts/docs-check` / `scripts/check_platform_parity.py` 验证；
2. Web 视觉与交互通过构建并启动隔离栈真实浏览器实测（覆盖侧栏橙黄点、顶栏 Owner vs 非 Owner 横幅、`AI 协作` 中 `agent_processing_failed` 提示卡、展开详情与点击「重试处理」的状态收敛）；
3. iOS 通过契约产物 `NativeHTTPValidation.js` 校验及 `src/IM/ios` Swift 源码/测试核对。

**验收前置**: 无外部付费或生产账号前置；所有模型失败、503、鉴权错误、`/stop` 中断与恢复重试场景均在本地隔离测试桩与隔离 IM 实例中确定性复现。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 契约、Node/PA 运行时与 IM 服务端全链路闭环 | 无 | 1 | `packages/product-contracts`、`packages/personal-assistant`、`apps/im-server`、`src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js` | **[reviewer]** 1) `classifyAgentFailure` 准确归类各类故障且无普通数字误命中；2) 全局 Agent 真实失败上报 `degraded` 与结构化失败回执，`/stop` 与备用成功不误报，首调用即失败也能关联触发入站消息，后续成功自动恢复 `healthy`；3) IM 保持发送方原消息 `completed` 并幂等落入/原地更新 `agent_processing_failed` 系统提示，Owner/非 Owner/跨 Agent/WS Replay/FTS 全路径隐私裁剪严密；4) 普通与 PA `send_message` 同步透出对端不可用状态，异步退信穿透群/话题与 PA 安全审核且不唤醒故障方、按 `health_epoch` 防风暴；5) 管理者 `retry-processing` 幂等重投并通过 `InboxStore.admitRetry` 完整闭环。<br>**[worker]** `product-contracts`、`personal-assistant`、`im-server` 新增与回归测试及 `test_runtime_dependency_contract.py` 全绿；`NativeHTTPValidation.js` 同步重新生成。 |
| M2 | Web/Desktop 与 iOS 原生界面对齐、内置文档同步与真实体验验收 | M1 | 1 | `src/IM/frontend`、`src/IM/ios/NanoIM`、`packages/personal-assistant/assets/skills/nanoassistant-docs` | **[reviewer]** 1) Web/Desktop 单聊、侧栏、联系人、新建会话与设置页三态头像圆点一致（`PairAvatar` 保持无圆点），健康态 WS 变更不重置设置页表单；2) 单聊与 `AI 协作` 顶栏异常横幅按 Owner/非 Owner 权限清晰分层且不挤压只读/禁写条；3) `agent_processing_failed` 系统提示卡主语与人话文案清晰、Owner 支持详情展开/快捷跳转/一键重试实时收敛，非 Owner 脱敏无管理入口；4) iOS 原生列表（含 PA 置顶行）、会话页横幅、本地化失败提示卡与 Owner 重试/跳转 `AgentConfigView` 对齐；5) 内置 `nanoassistant-docs` 排障文档同步。<br>**[worker]** 前端全量相关单测/集成测试通过；`docs-check` 与 `check_platform_parity.py` 通过；隔离栈真实 Web 界面实测并留存关键状态截图供独立体验审查复核。 |
