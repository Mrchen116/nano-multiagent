# Design Review: feat-852-observer-quiet-reporting

## Round 1

### Metadata

- **reviewer**: independent-design-reviewer (subagent `ffe62c74-e588-450c-80b3-c4722c04993c`)
- **target**: `docs/changes/feat-852-observer-quiet-reporting/` (worktree `.worktrees/feat-852-observer-quiet-reporting`)
- **review_mode**: `full`
- **mode_reason**: Gate 2 Round 1 首次全量独立设计审查（覆盖需求对齐、现状核实、核心边界、跨端数据流、Agent Context 设计模式、前端原型边界、delta-spec 与 milestone）。
- **started_at**: `2026-12-02T14:49:20+09:00`
- **completed_at**: `2026-12-02T14:57:47+09:00`
- **duration**: `8m 27s`

### Verdict

**Issues Found** — `0 CRITICAL / 3 WARNING`

### Coverage 与证据

- **现状断言与真实组装入口核实**：
  - **IM 提醒投射**：核实 `apps/im-server/src/gateway.ts:210-326,379-386`、`apps/im-server/src/conversation-access.ts:169-199` 与 `apps/im-server/src/notification-projector.ts:303-471`。广播与重放均经 `projectBroadcastNotificationHints` / `projectReplayNotificationHints` 投射 `notification_hint`；`conversationReaderIds` 仅包含 `conversation_participants` 成员与 `directAgentOwners` 观察者。当前 `!participant` 时仅将 `isMuted=false`、`conversationUnread=0`，仍会继续计算并输出 `eligible: true`（含 `permission.request` 与 `message.*`），与 `design.md` 现状分析一致。
  - **跨端提醒消费**：核实 Desktop `apps/desktop/src/notifications.rs:1472-1545`（`if !hint.eligible || hint.replayed == Some(true) { continue; }` 且 `apply_hint_conversation_unread` 写入 `conversation_unread = 0`）、Web `src/IM/frontend/src/features/chat/hooks/use-global-message-toast.ts:350-448,450-510` 与 iOS `src/IM/ios/NanoIM/Features/Chat/ChatStore.swift:1260-1295`。服务端统一对 `!participant` 返回 `eligible: false` 确实可一次性覆盖三端四类提醒，但 Web 的 `!hint.eligible` 静默预览刷新与无 `hint` 回退存在细节缺口（见 `R1-W3`）。
  - **列表分类、搜索与深链**：核实 Web `chat-types.ts:326-339`、`conversation-sidebar.tsx:228-295,428-456`、`chat-workspace-page.tsx:435,633-637,1923`、`message-pane.tsx:650,1226,1292-1416`；iOS `ChatModels.swift:133-163`、`ChatListView.swift:31-35,84-92,347`、`ChatMessageSearch.swift:92-110`、`NanoIMApp.swift:308-324`；IM 服务端 `message-search.ts:5-27`、`messaging.ts:1169-1204`。确认三端均支持无 `message_id` 的 `/chat/<cid>` 深链直达只读会话；Web/iOS 将 `is_observer` 归入 `agent-network`/`network` 对既有调用点（如 `DistillView`、`message-pane`、`matchedContacts`）无不良副作用。
  - **PA 收件与 Context 链路**：核实 `apps/im-server/src/personal-agent.ts:156-251,289-300,351-409`、`apps/im-server/src/messaging.ts:957-972`、`apps/im-server/src/work.ts:356-379,511-540`、`packages/personal-assistant/src/personal-assistant.ts:63-88`、`packages/personal-assistant/src/global-agent.ts:401-469,898-925,1146-1154`、`packages/personal-assistant/src/inbox.ts:806-875`、`packages/personal-assistant/src/tool-references.ts:600-623`、`packages/dsh-integration/src/personal-security.ts:352-387` 与 `packages/dsh-integration/src/policy/sources.ts:240-247`。确认 `pa.observations.read` 与普通 relay 均经 `global-agent.ts:419 -> personal.source() -> pa.source.admit`，且外部渠道也经 `external.ts:660` 走 `pa.source.admit`；`ToolReferences.result(..., 'inbox', body)` 会原样透传 `owner_can_read` 和 `conversation_url`。但将这两个字段放进 `sourceFacts()` 存在明显职责污染与性能/哈希波及（见 `R1-W2`）。
- **用户约束核对**：
  - 方案 A（非搜索态「全部」排除观察会话、统一收纳「AI 协作 / Network」）、覆盖全部只读观察会话、`is_muted` 仅管人类侧不联动 PA 收消息、PA 系统提示词保持极简（`personal-security.ts` 净增约 35 词且位于静态 `nano-personal-agent` order 805 段，不破坏缓存前缀）均已落实。
- **架构与复用判断**：
  - 复用 `notification-projector.ts` 跨端权威 `notification_hint`、`conversationAccess()`、既有 `/chat/<cid>` 路由和既有 `agent-network`/`network` 筛选页，未新增协议字段、数据库 schema 或多余导航开关，符合 `AGENTS.md` 跨包边界。
  - 唯一职责边界问题在 PA 链接计算落点：应由 `PersonalAgents.admitSource()`（以及可选由 `conversations(action="info")` 在 `inbox read` 实时刷新 IM 目标）承担，而非塞进被 8 处安全/授权/投递逻辑复用的 `sourceFacts()`（见 `R1-W2`）。
- **专项设计审查（Agent Context + 前端原型边界）**：
  - **Agent Context（设计模式）**：模型可见的 `inbox read` 页级字段与 `personal-security.ts` 增量语义清楚、无内部 ID 泄露、仅注入根 PA 主会话（不进入普通 Global / 内部子 Agent）、不破坏系统提示词缓存前缀；但在权限撤销窗口内存在 admission-time 陈旧链接风险（见 `R1-W2`），且实现后需明确区分“确定性装配验证”与“模型克制附链行为”（见 `R1-R2`）。
  - **前端体验与原型边界**：本次不新增 UI 控件、布局、视觉样式或文案，仅调整既有筛选页归属与静默规则，符合 `prototype-and-runbook.md` 跳过原型的条件，无需 `prototype.html` 或 SwiftUI 原型。
- **Delta-Spec、Milestone 与门禁检查**：
  - 在 worktree 运行 `./scripts/docs-check` 通过（`246 maintained Markdown sources, 75 required routes`）；核对 `scripts/check_platform_parity.py` 规则与五端对齐矩阵兼容。
  - M1 范围与退出标准清晰无并行冲突，但 3 份 IM delta-spec 的 `MODIFIED Requirements` 遗漏了既有仍适用的 canonical Scenarios（见 `R1-W1`）。

### 历史问题闭环

无（Round 1 首轮全量审查）。

### Issues

#### R1-W1 (WARNING): 三份 IM `MODIFIED Requirements` delta-spec 丢失了仍适用的既有 Scenarios

- **位置**：
  - `docs/changes/feat-852-observer-quiet-reporting/specs/im/web-chat-ux.md:28-35`（`### Requirement: Web 应用内新消息提醒按会话类型标识来源`）
  - `docs/changes/feat-852-observer-quiet-reporting/specs/im/ios-client.md:7-21`（`### Requirement: 前台提醒与后台限制明确`、`### Requirement: 原生客户端遵循 owner 只读观察权限`）
  - `docs/changes/feat-852-observer-quiet-reporting/specs/im/desktop-client.md:7-11`（`### Requirement: Desktop 主窗口保持既有 IM 业务权限、原生通知直达与按服务及账号隔离`）
- **证据**：
  - Canonical `docs/specs/im/web-chat-ux.md:763-787` 在 `Web 应用内新消息提醒按会话类型标识来源` 下包含 5 条仍适用的 Scenario（`私聊提醒沿用会话名并区分外部渠道发送方`、`群聊、话题与待决权限提醒标识来源并直达目标视图`、`桌面与移动端聊天导航入口未读汇总排除静音会话并实时同步`、`纯 UI 新消息`、`尚未加载聊天列表或名称暂不可得`），但 delta 仅写了新增的 1 条 `只读观察会话零打扰且不计未读`，其余 5 条全部缺失。
  - Canonical `docs/specs/im/ios-client.md:173-202` 在 `前台提醒与后台限制明确` 下原有 `后台及安装帮助`，在 `原生客户端遵循 owner 只读观察权限` 下原有 `原生只读聊天` 与 `观察会话列表与详情只读`，3 条均仍适用但在 delta 中被省略。
  - Canonical `docs/specs/im/desktop-client.md:105-132` 在 `Desktop 主窗口保持既有 IM 业务权限、原生通知直达与按服务及账号隔离` 下原有 5 条仍适用的 Scenario（含主窗口业务权限与通知直达、不叠加 `InAppToast`、HTTPS/切服确认、切服/账号隔离与断网保态、附件传输与预览），但 delta 仅保留了新增的 1 条 Scenario。
- **未修后果**：按 `MODIFIED Requirements` 整段替换归并规则，实施收尾归并 delta-spec 时会误删 13 条仍在生效的跨端核心验收条款，或迫使实施者自行猜测哪些旧条款需要保留。请在三份 delta-spec 中完整保留对应 Requirement 下所有仍适用的 canonical Scenarios（可对照本次 `web-chat-ux.md` 中 `Network 展示 Agent 私聊并标识只读` 的完整写法）。

#### R1-W2 (WARNING): 在 `PersonalAgents.sourceFacts()` 中计算 `owner_can_read` / `conversation_url` 会污染授权哈希、输入审核与 relay 载荷，且纯 admission-time 缓存存在撤权后陈旧链接风险

- **位置**：
  - `docs/changes/feat-852-observer-quiet-reporting/design.md:14, 54, 93-96, 125-128`
- **证据**：
  - 在 `apps/im-server/src/personal-agent.ts` 中，类名为 `PersonalAgents`（第 31 行，非 `design.md:125` 所写 `PersonalAgentService`），其 `sourceFacts(b, message)`（第 156 行）被 8 处逻辑直接复用：
    1. `messageEvidence`（第 213 行）直接展开 `...facts`，进而被 `authorizationGuard(b)`（第 388-395 行）遍历主人全部历史消息执行 `JSON.stringify(...)` 哈希，并被 `pa.input.context`（`personal-input-context.ts:41`）喂给独立输入安全审核模型；
    2. `messaging.ts:959`（`deliveryFacts`）直接展开 `sourceFacts()` 并持久化写入 `relay_tasks.payload_json`；
    3. `observations`（第 359 行）、`directOwnerMessage`（第 200 行）、`compactMessageEvidence`（第 225 行）、`authorization`（第 400 行）、`incident`（第 442 行）、`work.ts:511`（该处第 538 行已单独计算 `owner_can_read`）与 `personal-actions.ts:74`。
  - 把 `conversationAccess(...)` 与 `publicUrl` 拼装放入 `sourceFacts()` 会导致：热循环 `authorizationGuard` 对每条历史消息多跑一次权限查询且把 UI URL 混入授权指纹哈希（`publicUrl` 变动即牵连授权校验），同时把无安全语义的 `conversation_url` 注入安全审核输入与 `relay_tasks`。
  - 实际上，经核实 `global-agent.ts:418`（relay 与 `pa.observations.read` 双路径）和 `external.ts:660`（外部渠道镜像）都会走 `pa.source.admit` -> `PersonalAgents.admitSource()`（第 289-300 行），仅在 `admitSource()`（或由其调用的专用 helper）返回 `owner_can_read` 与 `conversation_url` 即可完全隔离影响面。
  - 此外，核实 `packages/personal-assistant/src/global-agent.ts:1149`：`inbox read` 在读取本地分页前本来就会同步执行一次 `const info = await this.query(binding, { action: 'info', target: baseTarget })`。若仅依赖消息到达时（`pa.source.admit`）落库在 `inbox` 的静态元数据，当主人在消息积压等待（最长 10 分钟背景批）期间被移出某私密群而 PA 仍留在群内时，PA 调用 `inbox read` 仍会拿到过期的 `owner_can_read: true` 与 `conversation_url`。
- **未修后果**：若按当前方案直接改动 `sourceFacts()`，会无故增大 `authorizationGuard` 查询成本并把 UI 链接写进安全审核证据与授权哈希；若不明确撤权时效或在 `conversations(action="info")`（`apps/im-server/src/work.ts:356`）侧为 IM 目标同步透出最新 `owner_can_read` / `conversation_url` 供 `inbox read` 刷新，撤权窗口内可能向 PA 提供已失效的可打开链接。建议将字段计算收口到 `admitSource()`（不改 `sourceFacts()`），并在 `global-agent.ts:1149` 的 `info` 返回上对 IM 目标按最新权限覆盖（外部渠道回退使用 `admitSource` 元数据）。

#### R1-W3 (WARNING): Web `useGlobalMessageToast` 静默预览更新方案在“首次新建观察会话”与“`hint.preview_text` 为空”路径下不闭合，且回退分支需显式拦截 `setAgentCompletionCandidate`

- **位置**：
  - `docs/changes/feat-852-observer-quiet-reporting/design.md:86, 107, 171`
- **证据**：
  - 核实 `apps/im-server/src/messaging.ts:536`：同事 Bob 首次给 Alice 的 PA 发私聊并创建新会话时，`this.membership(id, ids)` 仅广播给 `ids = [bob, alice_pa]`，Alice 不会收到 `conversation.membership_changed`。当 Bob 的首条 `message.created`（`sender_type === "user"`）经 `conversationReaderIds` 推送到 Alice 浏览器时：
    1. `["chat", "conversations"]` 缓存中尚无该 `conversationId`（`cachedConv === undefined`），且 `UserStreamNotificationHint`（`packages/product-contracts/src/client-parity.ts:76-95`）不包含 `is_observer` 字段。按 `design.md:107` 所写“收到 `!hint.eligible && !hint.replayed` 且为非本人观察会话新消息时”，客户端在冷缓存下无法判断该 `conversationId` 是否为观察会话；若实现者写成 `if (cachedConv?.is_observer)`，首次新建的「他人 ↔ 本人 PA」会话在 PA 完成回复前（或 PA 节点离线时）都不会触发列表刷新出现在「AI 协作」列表中。
    2. 核实 `apps/im-server/src/notification-projector.ts:407-470`：对 `!participant` 提前返回 `{ eligible: false, dedupe_key, ...baseFields }` 时不会填充 `hint.preview_text`、`hint.has_interactive_card` 与 `hint.attachment_name`。因此静默预览更新不能依赖 `hint.preview_text`，必须从 `payload`（`extractPreview(payload)` / `hasInteractiveCard(payload)`）构造预览，并且要排除 `threadRootId` 与 `system_notice`（避免话题回复或系统提示覆盖主列表预览），调用 `patchConversationPreview` 时显式传 `markUnread = false` 且 `explicitUnread = 0`。
    3. 核实 `src/IM/frontend/src/features/chat/hooks/use-global-message-toast.ts:456`：无 `hint` 的兼容回退分支在进入 `surfaceCandidate`（第 478 行）之前就先执行了 `if (completion.candidate && (!cachedConversation?.is_muted || mentionsSelf)) setAgentCompletionCandidate(...)`。如果未在第 456 行同步拦截 `cachedConversation?.is_observer`，回退分支仍会触发后台浏览器系统通知。
- **未修后果**：新建观察会话首条真人来信时在 Web「AI 协作」列表滞后或不可见；已有观察会话静默更新时因 `hint.preview_text` 为 `undefined` 写出空预览或被话题/系统帧误覆盖；无 `hint` 回退路径仍可能弹出后台系统通知。建议在 `design.md` 明确：`!hint.eligible && !hint.replayed` 且为非系统/非话题的 `message.sent` 或 `message.created(user)` 时，若 `!cachedConv` 则静默 `invalidateQueries(["chat", "conversations"])`，若 `cachedConv.is_observer` 则从 `payload` 构造预览调用 `patchConversationPreview(..., false, 0)`；同时在无 `hint` 回退分支第 456 行与 `surfaceCandidate` 均守卫 `!cachedConversation?.is_observer`。

### Recommendations

- **R1-R1（跨端未读总计防御性守卫一致性）**：`design.md:108` 为 iOS `Conversation.totalUnreadBadge()` 增加了 `item.is_observer != true` 守卫，但共享契约 `packages/product-contracts/src/client-parity.ts:237`（`computeUnreadBadgeTotal`，Web 使用）和 Desktop `apps/desktop/src/notifications.rs:228,330`（`replace_conversations` / `compute_unread_badge_total`）目前仅排除 `is_muted`。虽然服务端对观察者始终返回 `unread_count = 0`，建议在 TS/Rust/Swift 三端同步加入可选 `is_observer` 排除并补一条 parity fixture，保持三端未读归约契约完全一致。
- **R1-R2（PA 提示词微调与行为验证边界说明）**：
  1. 在 `packages/dsh-integration/src/personal-security.ts:363` 中，可将既有 `When source.owner_can_read=false` 精简为 `When owner_can_read=false`（减少 1 词），使其同时自然覆盖 `read_messages`/`search_messages` 的 `source.owner_can_read` 与 `inbox read` 的页级 `owner_can_read`。
  2. 对主人专属 PA 私聊（`ownerConversation`），`inbox read` 可一并省略 `owner_can_read` 与 `conversation_url`，与提示词 `optional owner_can_read/conversation_url for other chats` 严丝合缝，减少主人私聊每页冗余字段。
  3. 在 `design.md`「本次审查安排」中可顺手注明：单测与样例核对验证的是确定性上下文装配与权限边界，而“首次附链、连续追问不重复”的生成克制性属于 LLM 行为属性，在无真实模型试跑时标注为装配已验、行为未实测。
- **R1-R3（两处小命名/边界对齐）**：
  1. `design.md:119` 写 `messaging.ts` 传入 `p.id`，实际 `apps/im-server/src/messaging.ts:1170` 变量名为 `user`（应传 `user.id`）。
  2. `src/IM/ios/NanoIM/Features/Chat/ChatListView.swift:32` 当前使用 `search.isEmpty` 而第 84 行使用 `search.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty`，修改 `filtered` 时建议统一使用 `trimmed`，避免纯空格输入时搜索态与过滤态分裂。


### Author Resolutions

- **R1-W1**: `accepted` — 已在 `specs/im/web-chat-ux.md`、`specs/im/ios-client.md` 与 `specs/im/desktop-client.md` 中完整补回全部 13 条仍适用的 canonical Scenarios，避免归并 `MODIFIED Requirements` 时误删既有契约。
- **R1-W2**: `accepted` — 已更新 `design.md` 现状分析、既有约束、架构总览、关键决策 3、接口与数据流第 3 节与 M1 退出标准：不修改 `PersonalAgents.sourceFacts()`，改为在 `PersonalAgents` 新增 `ownerReadLink()` 由 `admitSource()`（回退）和 `work.ts` `conversations(action="info")`（实时刷新）分别透出，并经 `global-agent.ts:1149` 既有的 `info` 查询同步传给 `inbox.read()`，彻底隔离授权哈希/输入审核并解决撤权窗口陈旧链接问题。
- **R1-W3**: `accepted` — 已更新 `design.md` 关键决策 1、接口与数据流第 1 节与风险 1：明确 `!hint.eligible && !hint.replayed` 且为非系统、非话题新消息时，冷缓存（新建观察会话）静默失效刷新列表，已有观察会话直接从 `payload` 构造预览并以 `markUnread = false, explicitUnread = 0` 原位静默更新；无 `hint` 回退路径在第 456 行 `setAgentCompletionCandidate` 与 `surfaceCandidate` 两处同时守卫 `!cachedConversation?.is_observer`。
- **R1-R1**: `accepted` — 已在 `design.md` 现状分析、接口与数据流第 1 节、五端对齐矩阵与 M1 范围中纳入 TS (`client-parity.ts`)、Rust (`notifications.rs`)、Swift (`ChatModels.swift`) 三端可选 `is_observer` 未读总计排除及 parity fixture。
- **R1-R2**: `accepted` — 已在 `design.md` 接口与数据流第 3 节采纳三点建议：将 `When source.owner_can_read=false` 精简为 `When owner_can_read=false`；主人专属 PA 私聊同步省略 `owner_can_read` 与 `conversation_url`；在 Validation 与本次审查安排中区分确定性装配验证与未实测的 LLM 连续追问行为。
- **R1-R3**: `accepted` — 已修正 `design.md` 中的 `messaging.ts` 变量名（`user.id`）及 iOS `ChatListView.swift` 的 `trimmed` 搜索词统一判断。


---

## Round 2

### Metadata

- **reviewer**: independent-design-reviewer (subagent `ffe62c74-e588-450c-80b3-c4722c04993c`)
- **target**: `docs/changes/feat-852-observer-quiet-reporting/` (worktree `.worktrees/feat-852-observer-quiet-reporting`)
- **review_mode**: `delta`
- **mode_reason**: 核实 Round 1 全部 3 项 WARNING 与 3 项 Recommendation 的闭环情况，并重点审查本轮新增的有界设计变化：`PersonalAgents.ownerReadLink()` + `work.ts` `conversations(action="info")` 实时刷新经 `global-agent.ts:1149` 透传 `inbox.read()`、共享未读归约（TS/Rust/Swift + `src/IM/shared/unread-badge-test-cases.json`）及 Web 冷缓存/无 `hint` 回退细化；其余未变模块沿用 Round 1 全量证据。
- **started_at**: `2026-12-02T15:03:05+09:00`
- **completed_at**: `2026-12-02T15:04:12+09:00`
- **duration**: `1m 07s`

### Verdict

**Approved** — `0 CRITICAL / 0 WARNING`

### Coverage 与证据

- **本轮增量与波及范围核实**：
  - **PA 实时权限刷新链路（`R1-W2`）**：核实 `apps/im-server/src/work.ts:356-379` 与 `packages/personal-assistant/src/global-agent.ts:1149-1153,1316-1320`。`work.ts` 的 `action === "info"` 作用域内已持有 `personal`、`memory`、`baseTarget` 与 `this.ctx.personal`，可直接合并 `...this.ctx.personal.ownerReadLink(personal, baseTarget!)`；`global-agent.ts:1319` 的 `this.query(...)` 返回原始 `response.payload.result`（不经短 ID 改写 URL），`global-agent.ts:1149` 可直接透传最新 `owner_can_read` / `conversation_url` 给 `inbox.read()` 覆盖可能陈旧的 admission 元数据，且外部渠道仍优雅回退 `admitSource()` 元数据；`PersonalAgents.sourceFacts()` 完全不受改动。
  - **Web 静默预览刷新与回退守卫（`R1-W3`）**：核实 `design.md:92,117-120,186` 已明确区分冷缓存新建观察会话（`!cachedConv` 静默 `invalidateQueries`）与已有观察会话（从 `payload` 构造预览并传 `markUnread = false, explicitUnread = 0`，排除 `threadRootId` 和 `system_notice`），并在无 `hint` 回退路径的 `setAgentCompletionCandidate`（第 456 行）与 `surfaceCandidate` 双处守卫 `!cachedConversation?.is_observer`。
  - **三端共享未读归约（`R1-R1`）**：核实 `packages/product-contracts/src/client-parity.ts:97-104,237-244`、`apps/desktop/src/notifications.rs:225-249,330-341,1920-1960`、`src/IM/shared/unread-badge-test-cases.json` 与 `src/IM/ios/Tests/ConventionsParityTests.swift:18-69`。三端统一排除可选 `is_observer` 并共用黄金测试向量，契约闭合。
  - **三份 IM delta-spec 归并完整性（`R1-W1`）**：逐条比对 `specs/im/{web-chat-ux,ios-client,desktop-client}.md` 与 `docs/specs/im/{web-chat-ux,ios-client,desktop-client}.md`，确认全部 13 条既有仍适用 canonical Scenarios 均已完整保留并与新规则协调一致。
- **未受影响项保留**：
  - IM `notification-projector.ts` `!participant -> eligible: false` 广播/重放投射、IM `message-search.ts` 观察者归类 SQL、Web/iOS 列表分类与 `/chat/<cid>` 深链路由、前端原型边界判断及 `is_muted` 不联动 PA 收件等未变部分，均 `retained_from: Round 1`（本轮修订未改动其架构边界或前置假设）。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-W1` | `accepted` — 在三份 IM delta-spec 完整补回全部 13 条仍适用的 canonical Scenarios | 逐条核对 `specs/im/web-chat-ux.md:32-56`（5 条补全）、`specs/im/ios-client.md:15-28`（3 条补全）、`specs/im/desktop-client.md:9-37`（5 条补全），与 canonical spec 对应 Requirement 完全对齐 | `closed` |
| `R1-W2` | `accepted` — 不改 `sourceFacts()`，改为 `PersonalAgents.ownerReadLink()` 由 `admitSource()` 与 `work.ts` `conversations(action="info")` 分别透出并经 `global-agent.ts:1149` 实时覆盖 `inbox.read()` | 核对 `design.md:14,37,60,70,99-102,138-141,158,209` 并对照 `work.ts:356`、`global-agent.ts:1149,1319` 与 `personal-agent.ts:31,289`，确认 `sourceFacts()` 零污染且撤权窗口实时刷新闭环 | `closed` |
| `R1-W3` | `accepted` — 明确冷缓存新建观察会话静默失效列表、已有观察会话从 `payload` 构造预览并以 `(false, 0)` 原位更新、无 `hint` 回退双处拦截 `is_observer` | 核对 `design.md:20,92,117-120,186,209`，冷缓存、空 `hint.preview_text`、话题/系统帧排除及第 456 行 `setAgentCompletionCandidate` 均已闭合 | `closed` |

### Issues

无（`0 CRITICAL / 0 WARNING`）。

### Recommendations

- **R2-R1（实施时两处小细节提醒，不阻断）**：
  1. `design.md:114` 提到 `NotificationConversationSnapshot`，实际 `apps/desktop/src/notifications.rs:225,330` 的 `replace_conversations` 与 `compute_unread_badge_total` 直接操作 `&[serde_json::Value]`，实现时直接读取 `item["is_observer"].as_bool().unwrap_or(false)` 即可，无需新建冗余结构体。
  2. 向 `src/IM/shared/unread-badge-test-cases.json` 新增 `is_observer: true` 黄金用例时，记得同步在 `src/IM/ios/Tests/ConventionsParityTests.swift:26-55` 的局部测试结构体 `InputConv` 中补上 `let is_observer: Bool?` 并透传给 `Conversation(..., is_observer: raw.is_observer)`，确保 iOS parity 测试同步校验该字段。
