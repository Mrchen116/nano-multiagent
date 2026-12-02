# feat-852: 只读观察会话静默收纳与 PA 汇报克制附链 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- **IM 服务端 (`apps/im-server/src/`)**：
  - `notification-projector.ts`：负责在 `gateway.ts` 广播与重放 `/im/ws/user` 事件时，按接收者批量投射跨端权威 `notification_hint`（被 Desktop Rust、Web、iOS 三端统一消费）。当前 `participant = snapshot.participants.get(...)` 为 `undefined` 时（即只读观察者），仅将 `is_muted` 置为 `false`、`conversation_unread` 置为 `0`，仍会继续计算并输出 `eligible: true`，导致观察会话在全端触发提醒与 Web 本地未读反馈。
  - `message-search.ts` / `messaging.ts`：`GET /im/v1/messages/search?kind=...` 在按 `kind` 过滤时未结合当前查看者是否为成员，把观察者的 `user-agent` 私聊归为 `direct-agent` 而非 `agent-network`。
  - `personal-agent.ts` / `work.ts`：`PersonalAgents.admitSource()` 为 PA 的 `pa.source.admit` 返回准入元数据，`work.ts` 的 `conversations(action="info")` 在 PA 每次 `inbox read` 前同步被 `global-agent.ts:1149` 查询，但两者均未为非主人私聊提供 `owner_can_read` 与会话级链接 `conversation_url`。
- **共享客户端契约 (`packages/product-contracts/src/`、`src/IM/shared/`)**：
  - `client-parity.ts`：`UnreadBadgeConversationInput` 与 `computeUnreadBadgeTotal()` 当前仅排除 `is_muted`，未防御性排除可选 `is_observer`。
- **Web 前端 (`src/IM/frontend/src/`)**：
  - `features/chat/chat-types.ts`：`classifyConversationKind()` 仅将 `direct_kind === "agent-agent"` 判为 `agent-network`，未把 `is_observer === true` 的「他人 ↔ 本人 PA」私聊归入 `agent-network`。
  - `features/chat/components/conversation-sidebar.tsx`：`filtered` 在 `filter === "all"` 时未排除非搜索态的 `c.is_observer` 会话。
  - `features/chat/hooks/use-global-message-toast.ts`：当服务端 `notification_hint.eligible === false` 时已短路跳过 toast/通知/本地未读，但在 `!hint.eligible && !hint.replayed` 的实时消息到达时未处理新建观察会话列表刷新及已有观察会话静默预览更新，且无 `notification_hint` 的兼容回退分支在 `setAgentCompletionCandidate` 与 `surfaceCandidate` 均未排除 `cachedConversation?.is_observer`。
- **Desktop 客户端 (`apps/desktop/src/`)**：
  - `notifications.rs`：`classify_from_notification_hint` 与实时事件循环已由 `hint.eligible` 门控；`replace_conversations` / `compute_unread_badge_total` 同步补齐可选 `is_observer` 防御性排除与单测覆盖。
- **iOS 原生客户端 (`src/IM/ios/NanoIM/`)**：
  - `Features/Chat/ChatModels.swift`：`Conversation.category` 未将 `is_observer == true` 归为 `"network"`；`totalUnreadBadge()` 未显式排除 `is_observer == true`。
  - `Features/Chat/ChatListView.swift`：`filtered` 在 `category == "all"` 且未搜索（使用 `trimmed`）时未排除 `is_observer == true`。
  - `Features/Chat/ChatStore.swift`：有 `notification_hint` 时由 `hint.eligible` 门控；无 `notification_hint` 的兼容回退分支未排除 `is_observer == true`。
- **PA 节点侧与上下文 (`packages/personal-assistant/src/`、`packages/dsh-integration/src/`)**：
  - `packages/personal-assistant/src/personal-assistant.ts`：`source()` 透传 `pa.source.admit` 返回的可信字段至 `input.metadata`。
  - `packages/personal-assistant/src/global-agent.ts`：`inbox read` 在调用 `inbox.read()` 前会执行 `this.query(binding, { action: 'info', target: baseTarget })`，可直接把 IM 实时 `owner_can_read` / `conversation_url` 传给 `inbox.read()` 覆盖可能陈旧的 admission 元数据。
  - `packages/personal-assistant/src/inbox.ts`：`read()` 输出 PA 页级来源元信息（`name/conversation_type/delivery/channel`），当前不含 `owner_can_read` 与 `conversation_url`。
  - `packages/dsh-integration/src/personal-security.ts`：PA 系统提示词中的 `Read and attribute sources` 段已说明 `source.url` 与 `owner_can_read=false` 规则，需用极简增量说明 `inbox read` 的 `conversation_url` 及“首次/新实质结论附一次、追问不重复”的克制原则。

### 既有约束

- 遵循 `AGENTS.md` 跨包边界：`apps/im-server` 不依赖 DSH；`packages/personal-assistant` 与 `packages/dsh-integration` 遵守既有公开接口边界。
- `UserStreamNotificationHint`（`packages/product-contracts/src/client-parity.ts`）已是跨端单一提醒契约，无需扩张破坏性协议字段即可通过 `eligible: false` 实现全端一致静默。
- 不得修改 `PersonalAgents.sourceFacts()`（其被 `messageEvidence()` -> `authorizationGuard()` 全量历史哈希、`pa.input.context` 安全审核及 `relay_tasks.payload_json` 复用），避免把 UI URL 混入授权指纹与审核载荷。
- 保留观察者在 `conversationReaderIds()` 中的 `/im/ws/user` 事件投递，确保主动打开只读观察会话时消息实时可见，不退化为必须手动刷新。
- `is_muted` 严格保持“仅抑制人类自身提醒、不影响 PA 消息观察与读取”，不在 `personal-agent.ts` 或 `packages/personal-assistant` 中读取 `is_muted`。
- PA 系统提示词已较长，本次增量必须高度克制（仅在 `personal-security.ts` 原有来源引用段做极短句增补，不新增冗长段落或新工具）。

### 可复用能力

- **跨端 `notification_hint` 投射与消费**（`apps/im-server/src/notification-projector.ts`、`apps/desktop/src/notifications.rs`、`use-global-message-toast.ts`、`ChatStore.swift`）：**直接复用并补齐观察者门控**。服务端将非成员（观察者）统一投射为 `eligible: false`，Desktop（macOS / Windows）、Web 与 iOS 立即共享同一静默权威，无首条消息/跨页冷缓存竞态。
- **既有 `/chat/<conversation_id>` 站内深链路由**（Web `TaskGraphLink`、Desktop 主窗口导航、iOS `NanoIMApp.swift` `.environment(\.openURL)` 与 `MarkdownView.swift`）：**直接复用**，三端均已支持点击 `${publicUrl}/chat/<id>` 跳转对应只读会话。
- **既有 `conversationAccess(db, cid, owner_user_id)` 与 `publicUrl` 链接构造**（`apps/im-server/src/work.ts:495-496`）：**直接复用**到 `PersonalAgents.admitSource()` 与 `work.ts` `conversations(action="info")`，由中心权威判定 `owner_can_read` 并构造会话级 `conversation_url`。
- **随包内置 Skills 检查**：核查 `packages/personal-assistant/assets/skills/`（含 `nanoassistant-docs`、`nano-proactive-care`、`nano-ongoing-work`），本次未新增/改名工具或配置项，仅在 `inbox read` 页级可选元信息补充 `owner_can_read`/`conversation_url` 且不改变既有工具参数或用户配置入口，无需修改随包内置 Skills。

### 相关历史

- `origin/develop` 近期已完成跨端 `notification_hint` 与静音一致性改造（`apps/im-server/src/notification-projector.ts`、`apps/desktop/src/notifications.rs`、`apps/im-server/tests/notification-parity.test.ts`、`docs/specs/im/web-chat-ux.md`、`docs/specs/im/desktop-client.md`、`docs/specs/im/ios-client.md`），为本 unit 提供了现成的统一提醒投射层。

## 架构总览

```mermaid
flowchart LR
  subgraph IM["apps/im-server"]
    NP["notification-projector.ts<br/>!participant -> eligible:false"]
    MS["message-search.ts<br/>observer direct -> agent-network"]
    PA_A["personal-agent.ts admitSource()<br/>+ work.ts conversations(info)<br/>实时 owner_can_read + conversation_url"]
  end

  subgraph Clients["客户端消费（Web / Desktop / iOS）"]
    Web["Web & Desktop WebView<br/>All排除observer / Network收纳全部observer<br/>静默刷新新建会话与列表预览"]
    Desk["Desktop Rust Host<br/>hint.eligible==false 自动静默<br/>unread汇总排除is_observer"]
    iOS["iOS Native<br/>All排除observer / Network收纳全部observer<br/>fallback 守卫 + badge 排除observer"]
  end

  subgraph PA["Gateway / PA"]
    INB["personal-assistant.ts + global-agent.ts + inbox.ts<br/>info实时覆盖 / admit回退 -> inbox read页级透出"]
    PRM["personal-security.ts<br/>极简增补：首次/新结论附一次，追问不重复"]
  end

  NP -->|"user-stream notification_hint"| Web
  NP -->|"user-stream notification_hint"| Desk
  NP -->|"user-stream notification_hint"| iOS
  MS -->|"GET /im/v1/messages/search"| Web
  MS -->|"GET /im/v1/messages/search"| iOS
  PA_A -->|"pa.source.admit / conversations(info)"| INB --> PRM
```

**Before -> After**：
- **提醒链路**：Before 时观察者收到 `notification_hint.eligible = true`，导致全端弹窗 + Web 假未读；After 时 `notification-projector.ts` 对 `!participant` 统一输出 `eligible = false`，Desktop/Web/iOS 全端零弹窗、零未读，同时继续接收事件流保证打开观察会话时实时更新、新建或已有观察会话列表预览静默刷新。
- **列表与搜索**：Before 时「他人 ↔ 本人 PA」被归入 `direct-agent`（助手）且所有观察会话混入「全部」；After 时所有 `is_observer` 会话统一归入 `agent-network` / `network`（AI 协作），非搜索态从「全部」移出，搜索与深链仍直达。
- **PA 汇报附链**：Before 时 `inbox read` 无链接字段，PA 汇报对外沟通缺少便捷入口；After 时 `inbox read` 为非主人私聊提供实时权威 `owner_can_read` 与 `conversation_url`（IM 目标由 `conversations(action="info")` 实时刷新、外部渠道回退用 `admitSource` 元数据），PA 用极简规则在首次汇报或新实质结论时附链一次、持续追问不重复贴链。

## 关键决策

1. **由服务端 `notification-projector.ts` 对所有非成员（`!participant`）统一输出 `eligible: false`，作为全端静默唯一权威**
   - 理由：覆盖 `human_message`、`mention`、`message_completed`、`chat_permission` 全部四类提醒（观察者 `can_write = false` 亦不可审批权限卡）；在首条新会话或用户停留在非聊天页且本地未缓存列表时仍 100% 准确静默；零协议破坏，Desktop（macOS/Windows）、Web、iOS 自动一致生效。
   - 拒绝备选：仅在客户端按 `cachedConversation?.is_observer` 过滤。拒绝原因：新联系人首次找 PA 或页面未加载聊天列表时 `cachedConversation` 缺失，仍会误弹首条提醒或迫使客户端引入复杂异步查表。
   - 风险：Web 在 `hint.eligible === false` 时提前 return，可能让新建观察会话或后台已有观察会话在「AI 协作」列表里预览滞后。应对：对 `!hint.eligible && !hint.replayed` 且为非系统、非话题的 `message.sent` / `message.created(user)`，冷缓存时静默失效刷新列表，已有观察会话时直接从 `payload` 构造预览并以 `markUnread = false, explicitUnread = 0` 原位更新。

2. **所有 `is_observer === true` 会话在 Web、iOS 与服务端消息搜索中统一归入 `agent-network` / `network`，非搜索态从 `all`（全部）移除**
   - 理由：消除「他人 ↔ 本人 PA」混入「助手」Tab 以及后台对外沟通顶屏刷屏的视觉打扰；保留「全部」下的关键词搜索命中与 `/chat/<id>` 深链直达，确保主人想翻查细节时一搜即达或一点即达。
   - 拒绝备选：将观察会话留在「全部」里仅做视觉弱化。拒绝原因：用户已明确选择方案 A，避免多个联系人同时找 PA 时把主列表挤满。
   - 风险：检查 `classifyConversationKind` 在 Web 其他调用点（`chat-workspace-page.tsx:634`、`message-pane.tsx:650`）的影响：`message-pane.tsx` 对 `is_observer` 已隐藏输入框、菜单和配置按钮，`chat-workspace-page.tsx` 对 `is_observer` 亦已屏蔽私聊设置入口，归类为 `agent-network` 无不良副作用。

3. **在 `PersonalAgents.admitSource()` 与 `conversations(action="info")` 独立计算 `owner_can_read` / `conversation_url`（不改 `sourceFacts()`），并在 `inbox read` 优先使用 `info` 实时结果**
   - 理由：保持 `PersonalAgents.sourceFacts()` 纯净，避免污染 `authorizationGuard()` 历史哈希、`pa.input.context` 安全审核证据和 `relay_tasks.payload_json`；同时复用 `global-agent.ts:1149` 既有的 `conversations(action="info")` 同步查询，保证即使消息积压期间主人权限被撤销，`inbox read` 仍实时反映当前 `owner_can_read`，不向 PA 吐出过期链接；外部渠道（如无 IM 实时覆盖）回退采用 `admitSource()` 元数据；对主人专属 PA 私聊同时省略 `owner_can_read` 与 `conversation_url`，避免自引用噪音。
   - 拒绝备选：修改 `sourceFacts()` 或仅依赖 admission-time 静态缓存。拒绝原因：前者污染 8 处安全/投递路径与授权哈希；后者在 10 分钟观察批或离线积压窗口内撤权后会吐出失效链接。
   - 风险：无新增网络往返（`global-agent.ts:1149` 原本已调用 `conversations(action="info")`）。

## 接口与数据流

### 1. 提醒投射与静默流（IM Server -> Desktop / Web / iOS）

- `apps/im-server/src/notification-projector.ts` -> `projectSingleHint()`:
  - 现有逻辑已通过 `snapshot.participants.get(\`${cid}\0${viewerId}\`)` 查询接收者是否属于该会话的 `conversation_participants`。
  - 当 `cid` 非空且 `!participant` 时，当前接收者必为只读观察者（`conversationReaderIds` 仅包含 `conversation_participants` 成员和 `directAgentOwners` 观察者）：直接返回 `{ eligible: false, dedupe_key, ...baseFields }`（涵盖 `permission.request` 与 `message.*`），且 `conversation_unread` 保持 `0`。
- 客户端消费与防御性回退：
  - **共享未读归约（TS / Rust / Swift 三端一致）**：
    - `packages/product-contracts/src/client-parity.ts`：`UnreadBadgeConversationInput` 增加可选 `is_observer?: boolean | null`，`computeUnreadBadgeTotal()` 排除 `item.is_observer === true`。
    - `apps/desktop/src/notifications.rs`：`NotificationConversationSnapshot` 增加可选 `is_observer: Option<bool>`（serde default），`replace_conversations()` / `compute_unread_badge_total()` 排除 `is_observer == Some(true)`，并在实时事件循环继续由 `if !hint.eligible || hint.replayed == Some(true) { continue; }` 静默拦截全部提醒；补齐 parity fixture 与 Rust 单测。
    - `src/IM/ios/NanoIM/Features/Chat/ChatModels.swift`：`Conversation.totalUnreadBadge()` 排除 `item.is_observer == true`；`ChatStore.swift` 无 `hint` 回退分支增加 `$0.is_observer != true`。
  - **Web (`use-global-message-toast.ts`)**：
    - `hint` 路径：当 `!hint.eligible && !hint.replayed` 时，不触发 toast、桌面通知或 `markLocalUnreadFeedback`；若是主时间线非系统用户消息（`!threadRootId && payload.system_notice == null && (event.eventType === "message.sent" || (event.eventType === "message.created" && payload.sender_type === "user"))`）：
      - 若 `cachedConv` 尚不存在（冷缓存首次新建观察会话，因 `membership` 广播不含观察者）：静默调用 `queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] })` 使其立即出现在「AI 协作」列表；
      - 若 `cachedConv?.is_observer` 为真：直接从 `payload`（`extractPreview(payload)` / `hasInteractiveCard(payload)`）构造预览（不依赖早返回时为空的 `hint.preview_text`），调用 `patchConversationPreview(previous, conversationId, candidate, false, 0)` 原位静默更新预览与时间（`markUnread = false, explicitUnread = 0`）。
    - 无 `hint` 兼容回退路径：在第 456 行 `setAgentCompletionCandidate` 之前和 `surfaceCandidate` 内均显式守卫 `!cachedConversation?.is_observer`（为观察会话时零提醒、零本地未读，仅原位静默刷新预览）。

### 2. 列表分类与搜索一致性

- **Web**：
  - `chat-types.ts`：`classifyConversationKind(c)` 签名扩展接收可选 `is_observer?: boolean`，当 `c.is_observer === true` 时直接返回 `"agent-network"`。
  - `conversation-sidebar.tsx`：`filtered` 在 `filter === "all" && !q && c.is_observer` 时返回 `false`；有搜索词 `q` 时保留匹配命中；`filter === "agent-network"` 展示全部 `is_observer` 会话与纯 Agent 群。
- **iOS**：
  - `ChatModels.swift`：`Conversation.category` 在 `is_observer == true` 时优先返回 `"network"`。
  - `ChatListView.swift`：`filtered` 统一使用 `let trimmed = search.trimmingCharacters(in: .whitespacesAndNewlines)`，在 `category == "all" && trimmed.isEmpty && $0.is_observer == true` 时排除，搜索非空时保留匹配命中。
- **IM Server 消息搜索**：
  - `message-search.ts`：`searchMessages()` 接受可选 `viewerId?: string`（由 `apps/im-server/src/messaging.ts:1170` 传入 `user.id`）。当 `kind !== 'all'` 且 `t.type = 'direct'` 时，若 `viewerId` 不在 `conversation_participants` 中（`COUNT(u.id) FILTER (WHERE u.id=?) = 0`），归类为 `'agent-network'`。`kind === 'all'` 保持不按类别过滤，仍可搜出观察会话消息。

### 3. PA Context 与克制附链（Agent Context Engineering）

- **Consumer**：仅根 PA 主会话（`config.personal` 且非内部执行子 Agent）；普通 Global、single_thread 与内部子 Agent 均不消费这些字段和提示句。
- **Context Lifecycle**：
  - **实时刷新 + 准入回退**：
    - `PersonalAgents`（`apps/im-server/src/personal-agent.ts`）新增内部 helper `ownerReadLink(b, conversationId)`（不改 `sourceFacts()`）：当 `this.ownerConversation(b, conversationId)` 为真时返回 `{}`（主人自身私聊省略两字段）；否则实时计算 `owner_can_read = Boolean(conversationAccess(this.db, conversationId, b.owner_user_id))`，仅在为真时附加 `conversation_url = "${this.ctx.publicUrl.replace(/\/$/, '')}/chat/${encodeURIComponent(conversationId)}"`。
    - `PersonalAgents.admitSource()` 合并 `...this.ownerReadLink(b, m.conversation_id)` 返回给 `personal-assistant.ts` `source()`，写入/清理 `input.metadata.personal_owner_can_read` 与 `personal_conversation_url`（作为外部渠道或本地回退元数据）。
    - `work.ts` 的 `conversations(action="info")` 对 PA 非 memory 请求（`personal && !memory`）合并 `...this.ctx.personal.ownerReadLink(personal, baseTarget!)` 返回实时最新权限与链接。
    - `packages/personal-assistant/src/global-agent.ts:1149-1153` 将本次 `info` 响应中的 `owner_can_read` / `conversation_url`（若存在）透传给 `inbox.read()` 作为页级权威值；若 `info` 未携带（如外部渠道或直连单测），`inbox.read()` 回退读取本页最新一条消息的 `personal_owner_can_read` / `personal_conversation_url`。
  - **换窗与缓存前缀影响**：提示词修改位于固定系统段 `nano-personal-agent`（order 805）内部、净增约 34 词，不含动态变量，不破坏提示词缓存前缀稳定性；原会话历史恢复继续沿用 `read_messages` 既有的 `source.url` 与 `source.owner_can_read`。
- **Model-visible Before / After**：
  - `inbox read` 页级 JSON：
    - Before: `{ target, name, conversation_type, delivery, channel, messages }`
    - After（他人私聊 PA，主人可读）: `{ target, name, conversation_type, delivery, channel, owner_can_read: true, conversation_url: "https://<host>/chat/<cid>", messages }`
    - After（主人自身 PA 私聊）: `{ target, name, conversation_type, delivery, channel, messages }`（省略 `owner_can_read` 与 `conversation_url`）
    - After（主人无权读取或已撤权的会话）: `{ target, name, conversation_type, delivery, channel, owner_can_read: false, messages }`（省略 `conversation_url`）
  - PA 系统提示词（`packages/dsh-integration/src/personal-security.ts` `Read and attribute sources` 段）：
    - Before:
      - `Inbox read places target, name, conversation_type, delivery and channel at page level; each message carries its sender, time and original content.`
      - `For factual answers cite the original message with source.url from read_messages or search_messages. If Inbox supplied only IDs, query the message with read_messages(message_id=...) for its link. A link does not grant access. When source.owner_can_read=false, identify it as a conversation only you can access and summarize the relevant facts for the owner; do not imply the owner can open that link.`
    - After（仅极简增补，并将 `source.owner_can_read=false` 精简为 `owner_can_read=false` 同时覆盖两路）：
      - `Inbox read places target, name, conversation_type, delivery, channel, and optional owner_can_read/conversation_url for other chats at page level; each message carries its sender, time and original content.`
      - `For factual answers cite the original message with source.url from read_messages or search_messages. If Inbox supplied only IDs, query the message with read_messages(message_id=...) for its link. When first reporting an external exchange or a new substantive outcome to the owner, include conversation_url (when owner_can_read=true) once so they can inspect details; do not repeat the same link across follow-up turns. A link does not grant access. When owner_can_read=false, identify it as a conversation only you can access and summarize the relevant facts for the owner; do not imply the owner can open that link.`
- **Interactions**：与 `read_messages` / `search_messages` 的 `source.url` 互补——汇报整体沟通结果用 `inbox read` 的 `conversation_url`（直达会话尾部查看来龙去脉），引用某条特定原话证据仍用 `source.url`（锚定 `message_id`）；`owner_can_read=false` 时两端均禁止暗示主人可打开链接。
- **Validation**：
  - 确定性装配与边界验证：单测覆盖 `admitSource`、`conversations(action="info")`、`inbox read` 对四类情形（他人↔PA 可读、主人↔PA 自身省略、主人不可读私密群、消息积压后撤权由 `info` 实时覆盖）的输出，且验证 `sourceFacts()` 未受影响；单测覆盖 `personal-security.ts` 系统提示词精确包含克制附链指引、字数增量受控且普通 Global/子 Agent 不注入。
  - LLM 行为边界说明：“首次附链、连续追问不重复”的模型生成克制性属于 LLM 行为属性；本轮验证聚焦确定性上下文装配与权限边界，若未执行真模型多轮试跑，将在验收记录中如实标注为“装配与边界已验证，LLM 连续追问克制行为未实测”。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 改动 `chat-types.ts`、`conversation-sidebar.tsx`、`use-global-message-toast.ts` 及共享 `client-parity.ts`：观察会话归入 `agent-network`、非搜索态从 `all` 移出、零提醒零本地未读（含冷缓存新建观察会话静默刷新与无 `hint` 回退守卫）；由前端 Vitest 与共享契约单测覆盖 |
| `Desktop (macOS)` | `shared` | 主窗口复用 Web 前端；Rust 原生通知宿主（`apps/desktop/src/notifications.rs`）消费服务端 `notification_hint.eligible` 对观察者自动静默，并同步在 `replace_conversations` / `compute_unread_badge_total` 中排除 `is_observer`；补 Rust 单测验证 |
| `Desktop (Windows)` | `shared` | 同 `Desktop (macOS)`，共享同一套 WebView 前端与 `apps/desktop/src/notifications.rs` `notification_hint.eligible` 与未读归约判定 |
| `iOS` | `native-sync` | 改动 `ChatModels.swift`、`ChatListView.swift`、`ChatStore.swift`：观察会话归入 `network`、非搜索态（按 `trimmed`）从 `all` 移出、fallback 提醒与 `totalUnreadBadge` 排除 `is_observer == true`；由 `swift test` 单测覆盖 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 本次不涉及 `apps/node` 跨三系统宿主机生命周期或 CLI 变更；PA 上下文字段与系统提示词通过共享包 `packages/personal-assistant` 与 `packages/dsh-integration` 统一生效，由对应包单测覆盖 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 代码与 Context 审查组 | 实现 diff 是否完整覆盖观察会话静默（含冷缓存新会话静默刷新与无 `hint` 回退）、三端未读归约一致性、列表/搜索分类一致性与 `sourceFacts()` 隔离？PA 的 `inbox read` 实时权限刷新、精简提示词增量是否准确、克制、无权限泄露且不破坏缓存前缀？delta-spec 归并是否保留全部仍适用的既有 Scenarios？（明确区分确定性装配单测与未实测的 LLM 连续追问行为） | `change-code-review` + `agent-context-review`（M1 收尾，同一独立审查者合并执行） | 核对全量 diff、服务端/Web/iOS/Desktop/PA/共享契约单测结果、`docs-check` 与 `check_platform_parity` 输出，以及 `personal-security.ts` Before/After 提示词与 `inbox read` 实际输出样例 |

## 契约层增量 (delta-spec)

- `im/web-chat-ux`: 增量见 [`specs/im/web-chat-ux.md`](specs/im/web-chat-ux.md)（对齐 `docs/specs/im/web-chat-ux.md`：Network 统一收纳全部只读观察会话、「全部」非搜索态排除观察会话、观察会话零提醒与零未读，完整保留既有适用 Scenarios）
- `im/ios-client`: 增量见 [`specs/im/ios-client.md`](specs/im/ios-client.md)（对齐 `docs/specs/im/ios-client.md`：原生观察会话零前台提醒、零总未读、收纳于 AI 协作且可搜索/深链直达，完整保留既有适用 Scenarios）
- `im/desktop-client`: 增量见 [`specs/im/desktop-client.md`](specs/im/desktop-client.md)（对齐 `docs/specs/im/desktop-client.md`：Desktop 原生通知与角标同样排除只读观察会话，完整保留既有适用 Scenarios）
- `gateway/personal-agent`: 增量见 [`specs/gateway/personal-agent.md`](specs/gateway/personal-agent.md)（对齐 `docs/specs/gateway/personal-agent.md`：PA `inbox read` 页级按实时权限提供 `owner_can_read` 与 `conversation_url`，汇报时克制附链）

## 风险与回退

- **风险 1（新建观察会话或后台观察会话预览滞后）**：`notification_hint.eligible = false` 且 `membership` 广播不含观察者。缓解：在 `use-global-message-toast.ts` 对 `!hint.eligible && !hint.replayed` 且为非系统、非话题的新消息，冷缓存时静默失效刷新列表，已有观察会话时直接从 `payload` 构造预览并以 `markUnread = false, explicitUnread = 0` 原位更新。
- **风险 2（撤权窗口内旧链接泄露）**：消息在 10 分钟观察批等待期间主人可能失权。缓解：`global-agent.ts:1149` 已在每次 `inbox read` 前同步调用 `conversations(action="info")`，由 `work.ts` 实时返回最新 `owner_can_read` / `conversation_url` 覆盖旧元数据。
- **风险 3（PA 提示词过长或过度贴链）**：缓解：提示词净增约 34 词，主人私聊省略两字段，并明确追问轮次不重复贴同一链接。
- **回退方案**：所有改动均无数据库 schema 变更与数据迁移，单 PR 即可整包干净回退。

## 一次性部署迁移

无

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻服务（本次全部可通过确定性单测、跨包契约测试与文档门禁验证） | N/A | N/A | N/A |

**Review 驱动方式**: 基于本 worktree 运行 IM 服务端测试（`notification-parity.test.ts`、消息搜索与 PA admission/info 测试）、共享契约测试（`product-contracts`）、Web 前端测试（`use-global-message-toast`、`conversation-sidebar`、`chat-types`）、Desktop Rust 测试（`notifications.rs`）、iOS Swift 测试（`ConventionsParityTests` 及列表分类测试）、PA/DSH 测试（`inbox`、`personal-assistant`、`global-agent`、`personal-security`）、`./scripts/docs-check` 与 `python3 scripts/check_platform_parity.py`。本次未改变页面视觉布局结构，不强制起全栈真服务。

**验收前置**: 本机 Node/pnpm、Rust cargo（验证 `apps/desktop` 单测）及 macOS Swift toolchain（验证 `src/IM/ios` `swift test`）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 只读观察会话全端静默收纳与 PA 汇报克制附链 | 无 | A | `apps/im-server/src/{notification-projector.ts,message-search.ts,messaging.ts,personal-agent.ts,work.ts}`, `packages/product-contracts/src/client-parity.ts`, `src/IM/shared/`, `apps/desktop/src/notifications.rs`, `src/IM/frontend/src/features/chat/{chat-types.ts,components/conversation-sidebar.tsx,hooks/use-global-message-toast.ts}`, `src/IM/ios/NanoIM/Features/Chat/{ChatModels.swift,ChatListView.swift,ChatStore.swift}`, `packages/personal-assistant/src/{personal-assistant.ts,global-agent.ts,inbox.ts}`, `packages/dsh-integration/src/personal-security.ts` 及对应测试与规格归并 | **[reviewer]** (1) 所有只读观察会话（「他人 ↔ 本人 PA」与「Agent ↔ Agent」）在 Web、Desktop、iOS 零弹窗/零系统通知/零横幅/零未读红点，打开后仍实时更新，冷缓存新建观察会话能静默刷新进入「AI 协作」列表；普通成员会话提醒与静音边界不变。(2) Web/Desktop/iOS 的「全部」和「助手」列表不再混入观察会话，「AI 协作 / Network」统一收纳全部观察会话，搜索与 `/chat/<id>` 深链仍可直达。(3) `PersonalAgents.sourceFacts()` 不受污染，PA `inbox read` 仅为非主人私聊按实时权限提供 `owner_can_read` / `conversation_url`（撤权后不再给出链接），系统提示词增量极简且明确首次/新实质结论附链一次、连续追问不重复贴链。<br>**[worker]** (1) 服务端、共享契约、Web、Desktop Rust、iOS Swift 及 PA/DSH 相关单测全部通过。(2) `./scripts/docs-check` 与 `python3 scripts/check_platform_parity.py` 全部通过。(3) 完成独立代码 + Context 审查无未决问题，并按规范完整归并 delta-spec（不丢失既有 Scenarios）。 |
