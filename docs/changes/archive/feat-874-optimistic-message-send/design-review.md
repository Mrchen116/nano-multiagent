# Design Review — feat-874-optimistic-message-send

## Round 1

### Metadata

- **reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer` subagent)
- **target**: `docs/changes/feat-874-optimistic-message-send/`（[spec.md](spec.md)、[design.md](design.md)、[conversations-messages.md](specs/im/conversations-messages.md)、[web-chat-ux.md](specs/im/web-chat-ux.md)、[ios-client.md](specs/im/ios-client.md)、`M1-contract-server-web/`、`M2-ios-native-sync/`）
- **review_mode**: `full`
- **mode_reason**: R1 首次独立设计审查，完整核对现状断言、设计决策、用户约束、架构职责边界、五端对齐矩阵、delta-spec、前端体验设计决定与 Milestone 退出标准。
- **started_at**: `2026-12-05T15:53:21Z`
- **completed_at**: `2026-12-05T15:58:53Z`
- **duration**: `5m 32s`

### Verdict

**Issues Found** — `3 CRITICAL` / `5 WARNING` / `3 Recommendations`

> 按 `change-design-reviewer` 规则，`Approved` 仅适用于 `0 CRITICAL / 0 WARNING`。当前方案整体架构方向清晰、复用既有幂等与存储底座合理，但在 iOS 数据库迁移版本、服务端错误码分流契约、Web 既有重试/超时漏口、私聊离开竞态、PA 置顶入口失败标识、服务端 summary/WS 投影细节及部分交互/delta-spec 收口上存在会让下游实施走偏的实质问题，需修订后再进入复审。

---

### Coverage 与证据

1. **架构边界、职责划分与能力复用**
   - **架构红线核查**：方案严格遵守 `AGENTS.md` 边界——仅触及 `packages/product-contracts`、`apps/im-server`、`src/IM/frontend`、`src/IM/ios`，不反向依赖 PA/Node/DSH，不新增第二套消息协议或第二套本地持久化。不触及模型可见上下文或 `packages/personal-assistant/assets/skills/`（无需 `agent-context-review`）。
   - **复用评估**：直接复用 `POST /im/v1/conversations/:id/messages`、`GET /im/v1/conversations/:id/message-attempts/:key`、Web IndexedDB `im-message-attempts`（`attempts` store 主键 `['userId', 'conversationId', 'key']`）与 Desktop `desktopScopedKey` 隔离；iOS 复用 SQLite `pending_sends` 与 `ChatAttemptPersistence` 降级通道。新增前端 `optimistic-send-store.ts` 集中持有跨会话/话题出站状态机，职责归属清晰，避免在 `MessagePane` 与 `ThreadColumn` 重复实现发送队列。
   - **发现的现状偏差与接口缺口**：核查源码发现多处实际行为与设计假设不一致（见 `R1-C1`、`R1-C2`、`R1-C3`、`R1-W1`、`R1-W2`、`R1-W3`）。

2. **五端对齐矩阵与自动化检查**
   - 5 个平台名称与允许处置方式完全合规：`Web` (`native-sync`)、`Desktop (macOS)` (`shared`)、`Desktop (Windows)` (`shared`)、`iOS` (`native-sync`)、`Node (macOS / Windows / Linux)` (`platform-exempt`)。
   - 只读执行 `./scripts/docs-check`（243 maintained Markdown sources, 75 required routes）与 `python3 scripts/check_platform_parity.py --changed-files docs/changes/feat-874-optimistic-message-send/design.md --head-ref unit/feat-874-optimistic-message-send` 均通过。

3. **前端体验设计判断（`frontend-experience-review` 设计模式）**
   - **原型边界判断**：用户已明确授权沿用成熟商业 IM 惯例（[spec.md](spec.md) 澄清记录），且本次改动聚焦既有聊天气泡与列表行的局部发送状态增量，不改变页面导航结构，**不需要**为流程新建 `prototype.html`（iOS 原生同样跳过 HTML 原型）。
   - **交互与信息组织缺口**：见 `R1-W2`（PA 置顶入口漏标失败态）、`R1-W4`（本地气泡时钟偏移排序与 iOS 离线话题输入门禁）和 `R1-W5`（重新编辑草稿冲突交互形态、mention/附件回填还原、窄屏右对齐气泡旁失败态排布未收口）。

4. **Delta-spec 与 Current Specs 对照**
   - 已逐条对照 `docs/specs/im/conversations-messages.md`、`docs/specs/im/web-chat-ux.md`、`docs/specs/im/desktop-client.md`、`docs/specs/im/ios-client.md`。
   - 三个 delta target 路径正确，Desktop 声明 `no spec delta` 合理（与 `desktop-client.md` 既有 WebView 共享与热切换保态契约一致）。
   - 存在的 Scenario 遗漏与旧条款衔接缺口见 `R1-W4`。

5. **审查编组、一次性迁移与 Milestone 闭合度**
   - 审查编组（组 1 `change-code-review`，组 2 `frontend-experience-review` + `product-journey-review`）与风险匹配，无冗余或缺失 Gate；无一次性生产部署迁移（无需 `deployment-prompt.md`）。
   - M1（契约 + 服务端 + Web/Desktop）与 M2（原生 iOS）按平台族垂直拆分且串行依赖（M2 消费 M1 的 `NativeHTTPValidation.js` 与 `client_idempotency_key`），无并行文件冲突；但 M2 退出标准中的 GRDB 版本号（`R1-C1`）及 M1/M2 的撤权/解散状态码与 PA 入口验证需随以下问题同步修正。

---

### 历史问题闭环

无（R1 首轮审查）。

---

### Issues

#### `R1-C1` [CRITICAL] iOS GRDB 迁移版本号与现有 schema 冲突（误写为 `v6 → v7`，实际当前已是 `v11`）

- **位置**：[design.md](design.md) 现状分析（L24）、五端对齐矩阵（L56）、接口与数据流 §2（L142）、风险与回退（L236）、一次性部署迁移（L241）、Milestones M2（L260）。
- **证据**：核查 `src/IM/ios/NanoIM/Storage/ChatRepository.swift` L174-223，GRDB `DatabaseMigrator` 已依次注册至 `v11`：
  - `v7_message_task_cards`（L174）
  - `v8_write_blocked_reason`（L189）
  - `v9_actor_avatar_version`（L195）
  - `v10_thread_unread_counts`（L201）
  - `v11_thread_reply_text`（L210）
  - `cache_meta` 写入 `schema.version = '11'`（L223）
  - 此外 `pending_sends` 建表（L319-329）已包含 `created_at` 与 `last_error` 列，仅缺 `thread_root_message_id`、`failure_kind` 等新增列；且现有 `upsertPendingRow`（L971-980）使用 `INSERT OR IGNORE`，无法将后续失败状态写回已存在行，需要配套 `updatePendingFailure` 或 `ON CONFLICT DO UPDATE`。
- **未修后果**：M2 实施者按文档注册 `v7` 迁移将与 `v7_message_task_cards` 冲突或破坏 GRDB 迁移顺序，导致已有用户数据库打开失败或新列未建；按 `v6` 编写的迁移单测也无法覆盖真实线上 `v11` 库结构。
- **修订要求**：统一更正为 GRDB `v12` 迁移（如 `v12_pending_sends_outbox`、`schema.version = '12'`，幂等检查列是否存在），迁移单测基线改为从 `v11` 升级，并明确失败态持久化更新写入方法。

---

#### `R1-C2` [CRITICAL] 服务端拒绝/解散/冲突错误码分流与真实后端契约不符，会漏处理群解散与误伤可写 404

- **位置**：[design.md](design.md) 接口与数据流 §4 状态转换与错误分流矩阵（L196-203）、Milestones M1/M2（L259-260）。
- **证据**：核查 `apps/im-server/src/messaging.ts`、`threads.ts`、`message-attempts.ts` 与前端 `chat-workspace-page.tsx`：
  1. **群已解散返回 `409` 而非 `403/404`**：`apps/im-server/src/messaging.ts:257` 为 `if (mode === "write" && access.dissolved_at) fail(409, { code: "conversation_dissolved", ... })`。设计表 L201 仅写 `403 / 404 会话失权或已解散`，完全漏掉了 `409 conversation_dissolved`。
  2. **私聊只读 `403` 与失权收起行为不同**：`messaging.ts:259-264` 返回 `403 { code: "agent_private" | "agent_project_restricted" }`，按既有契约会话保留为只读而非从列表移除，但本地未发气泡同样应清理且不可重试。
  3. **`404` 存在多义性，前端既有 `isAccessDenied` 会误关会话**：`messaging.ts` 中 `404` 同时对应 `conversation_id not found`（L256，会话失权）、`reply target not found`（L671，引用原文已删）、`resource not found`（L626，引用附件失效），`threads.ts:306` 返回 `404 thread root not found`（话题根已删）。而 `chat-workspace-page.tsx:109-113` 将所有 `403/404` 统一判为 `isAccessDenied`，若不明确消歧（按 error detail/code 或参照 iOS `ChatStore.swift:1831-1834` 二次 `getConversation` 校验会话可写性），要么会把引用被删的正常会话误关掉，要么会把失权会话错留为可编辑失败气泡。
  4. **遗漏 `409 message_attempt_conflict`**：`message-attempts.ts:50` 对同键不同快照返回 `409 { code: "message_attempt_conflict" }`；iOS 既有 `ChatStore.swift:1788-1792` 遇到 409 会先查 `lookupMessageAttempt` 再决定，设计矩阵未收录该分支。
- **未修后果**：群解散时客户端不会清理本地未发气泡或错误展示「重新编辑」；引用原文已删或话题根已删时可能触发错误关闭整个会话，或与失权行为错乱。
- **修订要求**：按后端真实 `(status, code/detail)` 补全状态转换与错误分流矩阵，明确区分：
  - `409 conversation_dissolved` 与 `403 agent_private / agent_project_restricted` → 权限/只读终止（清理该会话本地未发气泡，刷新会话详情切只读提示，不强行删除历史可见会话）；
  - `404` 消歧规则（`conversation_id not found` → 失权收起；`reply target not found` / `thread root not found` / `resource not found` → 先核实会话可写性或按明确 detail 分流：`reply target not found` 转 `failed_non_retryable` 并在「重新编辑」清掉失效引用；`thread root not found` 清理该话题未发项并按既有话题不可用语义处理）；
  - `409 message_attempt_conflict` → 不可重试业务冲突（先只读核对排除回包竞争，确为冲突则转 `failed_non_retryable` 提示重新编辑或删除，不沿用旧冲突键重试）。

---

#### `R1-C3` [CRITICAL] Web 端 `createMessage` 内建静默二次 POST 与 `authFetch` 启动离线刷新路径存在超时漏口，且 `422 interaction_background_too_large` 丢失错误码

- **位置**：[design.md](design.md) 关键决策 3（L110-112）、接口与数据流 §3（L173-187）、§5（L207-208）。
- **证据**：
  1. **内建自动二次 POST 违背决策 3**：`src/IM/frontend/src/features/chat/chat-api.ts:151-159` 在 `createMessage` 的 `catch` 块里自动执行 `lookupMessageAttempt` 后直接 `return committed ?? await send()`。若未明确移除这一隐式二次 POST 并由 Outbox Store 统一编排「单次带超时 POST（15s）→ 单次带超时核对（8s）→ 判败」，一次弱网超时将变成 `15s + 8s + 15s = 38s`，直接违背决策 3 拒绝备选中的「前端遇到超时后自动静默再次 POST」。
  2. **`authFetch` 另一处 `forceRefreshSession()` 未被覆盖**：设计 §5（L208）只写了「`authFetch` 在 401 触发 `forceRefreshSession()` 时同步监听 `init?.signal`」。但 `src/IM/frontend/src/features/auth/auth-fetch.ts:62-79` 在 `sessionMode === "offline_cached" && !initialToken && !offlineRecovering` 时（例如页面刚刷新/Desktop 重载前 5 秒宽限期）也在 L74 无信号等待 `await forceRefreshSession()`！此时触发启动只读核对（8s）或首条发送（15s）同样会绕过超时挂起。
  3. **`422` 背景过大丢失结构化 `code`**：`chat-api.ts:132-138` 识别 `detail.code === "interaction_background_too_large"` 后抛出的 `Error` 只挂了 `{ status: 422 }`，丢弃了 `code` 字段；Outbox 无法可靠地将该 422 分流为 `failed_retryable` 而把其他 422 分流为 `failed_non_retryable`。
  4. **卡片保存接口未接入 `signal`/8s 超时**：`chat-api.ts:310-315` 的 `readInteractionDraft` / `saveInteractionDraft` 与 `interaction-background.ts:167-184` 的 `beginSend` / `flushInteractionDrafts` 当前均不接收 `AbortSignal` 或超时参数，无法兑现决策 3 承诺的「私聊卡片刷盘 8s 超时」。
- **未修后果**：Web/Desktop 在弱网下仍可能挂起 30–38 秒以上；冷启动 5 秒宽限期内只读核对无超时保护；私聊背景过大 422 可能被误判为不可重试 422 而丧失气泡一键「重试」。
- **修订要求**：在 [design.md](design.md) 明确：(1) 移除 `createMessage` 内部隐式二次 `send()`，改为支持调用方 `signal`/超时，由 Outbox 统一负责单次 POST → 单次核对 → 判败（同时确认非目标的卡片显式 `SendToChat` 仍保留既有单次超时保护）；(2) `authFetch` 的 **L74 `offline_cached` 刷新分支** 与 **L86 `401` 刷新分支** 均需响应 `init?.signal` 中止；(3) `createMessage` 保留结构化 `code`（至少 `interaction_background_too_large`、`conversation_dissolved`、`agent_private`、`agent_project_restricted`、`message_attempt_conflict`）与原始 `detail`；(4) 明确 `saveInteractionDraft` / `readInteractionDraft` 与 `beginSend`（以及 iOS `InteractionDraftCoordinator.flush`）如何落 8s 超时边界。

---

#### `R1-W1` [WARNING] 私聊乐观发送后立即切走会话与 `discardOnLeave` / `interactionDrafts.leave` 存在竞态，可能静默丢失交互背景

- **位置**：[design.md](design.md) 关键决策 2/5（L106-108、L117-119）、接口与数据流 §3（L170-172）、§4（L199）。
- **证据**：
  - Web：`src/IM/frontend/src/features/chat/chat-workspace-page.tsx:581-588` 在切换 `conversationId` 时立即执行 `discardOnLeave(previous)`，后者在 `interaction-background.ts:202-204` **同步**调用 `forgetLocalDrafts(cid, true)`（销毁本地未保存的 `records` 与 `handles`）并向服务端提交 `POST /interaction-background/discard`。
  - iOS：`src/IM/ios/NanoIM/Features/Chat/ChatStore.swift:60-64` 在 `selectedID.didSet` 立即调用 `interactionDrafts.leave(oldValue)`，同样会在离开会话时触发 `discardInteractionBackground`。
  - 在 0ms 非阻塞模型下，用户在私聊改完卡片后点击发送 M1、紧接着 0.5 秒内切往会话 B：若 `enqueue(M1)` 只是把 M1 放进异步队列，还没来得及刷盘或完成 POST，`discardOnLeave` 就会抢先清空本地未保存草稿句柄并向服务端写入 `discarded_through`，导致 M1 发送时服务端认为背景已被清除而静默丢失卡片背景！
  - 此外，当 M1 因卡片保存失败或 `422 interaction_background_too_large` 失败后用户点击气泡「重试」，必须明确与普通网络超时重试的区别：网络重试应先 `lookupMessageAttempt`（已落库则直接收敛，不重刷卡片），未落库再于私聊执行卡片刷盘 + POST（参考旧代码 `MessagePane.tsx:712` 的 `!retry` 曾跳过刷盘，新模型下如果上次是卡片保存失败或 422 未落库，重试时**必须**重新刷盘）。
- **未修后果**：破坏 `spec.md`「私聊存在未保存卡片改动时乐观发送成功」与「跨会话切换不打断后台发送」不变量；极端情况下卡片背景静默丢失或重试无法带上修改后的卡片状态。
- **修订要求**：在 [design.md](design.md) 明确私聊在途发送与 `discardOnLeave` / `interactionDrafts.leave` 的串行屏障契约：
  - 点击发送 M1 瞬间即同步捕获/冻结需刷盘的卡片刷盘任务（或登记「存在待发私聊消息的发送屏障」），若用户在 M1 完成卡片刷盘与 POST 前切走会话，`discardOnLeave` / `leave` 必须排在已在途普通发送完成后执行（或保留待刷盘记录直至该条发送出队），不得截断已提交 M1 的背景携带；
  - 明确「重试」时序：先只读核对 `GET /message-attempts/:key`（仅对曾发起过 POST 的项），确认未落库后若为私聊再执行 `awaitPendingDiscard` + `beginSend` / `flushDrafts`（8s 超时）+ `POST`。

---

#### `R1-W2` [WARNING] Web 与 iOS 均将个人助手（PA）置顶入口独立于普通会话列表，设计遗漏其后台失败红叹号展示

- **位置**：[design.md](design.md) 现状分析（L20、L25）、接口与数据流 §5（L211、L216）。
- **证据**：
  - Web：`src/IM/frontend/src/features/chat/chat-workspace-page.tsx:636` 显式将 `personalBinding.conversation_id` 从传入 `ConversationSidebar` 的 `ordinaryConversations` 中过滤掉，改由独立组件 `src/IM/frontend/src/features/chat/components/personal-agent-entry.tsx` 渲染（不经过 `ChatRowSummary`）。
  - iOS：`src/IM/ios/NanoIM/Features/Chat/ChatListView.swift:80-93` 同样将 `personalID` 从普通 `ForEach` 过滤掉，改由独立的 `personalRow(...)`（L180-214）渲染。
- **未修后果**：用户在最常用的 PA 私聊中发消息后切到其他聊天，若 PA 消息后台失败，Web 的 `PersonalAgentEntry` 与 iOS 的 `personalRow` 均无红叹号提示，直接违背 [spec.md](spec.md) 场景 4 与验收标准。
- **修订要求**：将 `src/IM/frontend/src/features/chat/components/personal-agent-entry.tsx`（Web）和 `ChatListView.personalRow`（iOS）纳入涉及范围、§5 关键细节及 M1/M2 退出标准，确保普通会话行与置顶 PA 行一致展示轻量失败红叹号。

---

#### `R1-W3` [WARNING] 服务端 `historySummary` 投影、WS 外部镜像过滤与前端 reducer 透传 `client_idempotency_key` 存在实现断层

- **位置**：[design.md](design.md) 现状分析（L12、L15、L20）、接口与数据流 §1（L128-134）。
- **证据**：
  1. **`historySummary()` SQL 未选择 `caller_idempotency_key`**：`apps/im-server/src/message-records.ts:229-266`（Web 主聊天 `listMessages?view=summary` 与 `messageContext` 的真实读路径）显式列出 SELECT 字段，排除了 `caller_idempotency_key`。若 `senderView` 依赖 `projectMessage` 挂出的内部字段，则必须同步在 `historySummary` SQL 中查出 `caller_idempotency_key`；若改为在 `senderView` 内部额外查 DB，则会在 50 条历史页引入 N+1 查询。
  2. **外部渠道镜像消息过滤不完整**：`apps/im-server/src/messaging.ts:801-805` 允许 `p.kind === 'gateway'` 以 `sender_type = 'user'`、主人 `sender_user_id` 写入外部镜像消息（带 `sender_source_id`）。设计 §1（L131）仅过滤 `shadow:` / `interaction:` 前缀，建议同时要求 `!message.sender_source_id`（即排除一切外部渠道镜像消息），避免非 `shadow:` 键误回显。
  3. **契约与前端 WS 透传落点缺失**：
     - `packages/product-contracts/src/im-user-events.ts:164-195`（`validateCanonicalUserStreamEvent`）应补充对 `payload.client_idempotency_key` 的类型校验（`undefined` 或非空 `string`）；
     - `src/IM/frontend/src/features/chat/chat-types.ts:221`（`WsEvent`）与 `src/IM/frontend/src/features/chat/chat-stream-reducer.ts:198-226`（`liveMessage()`）目前都不会把 `client_idempotency_key` 拷贝到 `Message` 上，设计现状分析漏列了 `chat-types.ts`，且未明示 `liveMessage()` 需透传该字段（并确保 `message.created` 落入 `conversation_events` 时已带该字段以便 `gateway.ts` 的 `replay()` 也能回显给本人、对他人剥离）。
- **未修后果**：`listMessages?view=summary` 或 WS `message.created` 到达前端后丢失 `client_idempotency_key`，导致回声/历史刷新去重失效退化为双气泡闪烁，或引发 50× N+1 查询回退。
- **修订要求**：在接口 §1 与现状分析补齐上述四处落点（`historySummary` 查列并经 non-enumerable 字段透传给 `senderView` 避免 N+1、`!sender_source_id` 过滤、`validateCanonicalUserStreamEvent` 校验、`chat-types.ts` + `liveMessage()` 透传及 `conversation_events` 写入/回放剥离闭环）。

---

#### `R1-W4` [WARNING] 本地气泡时钟漂移排序锚点、iOS 既有 `ChatStore`/`ThreadView` 耦合路径与 delta-spec 受影响条款尚未闭合

- **位置**：[design.md](design.md) 接口与数据流 §2（L146）、§5（L210-216）；[web-chat-ux.md](specs/im/web-chat-ux.md)；[ios-client.md](specs/im/ios-client.md)；[conversations-messages.md](specs/im/conversations-messages.md)。
- **证据**：
  1. **本机时钟偏移会导致乐观气泡错位/跳变**：Web `chat-stream-reducer.ts:121-130` 与 iOS `ChatModels.swift:363-365` 均按服务端 `created_at` 排序。若本机时间慢于或快于服务端（公网用户常见），用本地 `createdAt` 与服务端消息混排会把乐观气泡插进历史中间或在收敛时剧烈跳位。设计未明确「未确认/失败气泡固定作为独立尾段按本地入队顺序渲染在已确认时间线末尾、收敛后才按服务端 `created_at` 并入权威时间线」的排序不变量。
  2. **iOS 真实事件流与旧草稿耦合点未收口**：
     - `ChatStore.swift:1208-1413` 的 `consume(_ event:)` 收到 `message.created` 时目前**不**直接解析消息写入 `timelines`，而是仅标记 `dirtyChats` 触发 HTTP `scheduleRefresh()`，且在 L1359-1361 与 L785 仍通过 `threadRevision += 1` 触发 `ThreadView` 整页重拉！如果不在设计中明确 `ChatStore.consume` 收到本人 `message.created`（携带 `client_idempotency_key`）时如何原地收敛主聊/话题乐观项并避免多余的 `threadRevision += 1` 整页重载，iOS 的“WS 先到原地无闪烁收敛”无法成立。
     - `ThreadView.swift:100-102` 的 `writable` 条件包含 `!offline`，断网时 iOS 话题输入框会直接消失（而主聊 `ConversationView.swift:258` 不因离线隐藏输入框），与 Web 端“断网也能发并转失败气泡”的跨端一致要求存在明显差异，设计需明确是移除话题 `!offline` 隐藏限制还是声明平台差异边界。
     - `ChatRepository.swift:419`（`ORDER BY conversation_id, source_message_id, attempt_key` 会打乱多条连发顺序，须改为 `ORDER BY created_at ASC, rowid ASC`）以及 `ChatRepository.swift:806-809, 816-822` / `ChatStore.swift:1803-1808, 1871-1878` / `ConversationView.swift:90` 对 `drafts` 表的旧双向耦合须明确解除。
  3. **Delta-spec 漏改关联旧 Scenario**：
     - `docs/specs/im/web-chat-ux.md:719-722` 与 `docs/specs/im/ios-client.md:236-239` 在本次修改的同一 Requirement 下均有 `Scenario: 自动同步同一账号的最新卡片草稿`：「读取失败时保留本机编辑和正文并沿用普通发送失败反馈，下一次发送重新读取最新版本。」新模型下正文已不在输入框而是由失败气泡承载、通过气泡「重试」触发重新读取，但两份 delta-spec 均未同步修订该 Scenario。
     - `docs/specs/im/conversations-messages.md:711` 的 Requirement 标题仍写「同一次普通 Web 发送在结果未知时幂等恢复」，但 delta 内容已覆盖跨端（Web/Desktop/iOS）主聊天与话题的发送者回显与幂等核对，建议补充说明范围以免归并后标题与内容语义脱节（或保持 canonical 标题锚定并在 Requirement 概述句明确跨端适用）。
- **未修后果**：时钟漂移设备发消息出现气泡乱跳；iOS WS 回声仍触发整页刷新或断网话题无输入框；delta-spec 归并后同一 Requirement 下新旧 Scenario 自相矛盾。
- **修订要求**：补充乐观尾段排序锚点规则、明确 iOS `consume` / `ThreadView`（含离线输入行为与 `ThreadReplyWindow` 原位追加）/ `ChatRepository` 排序与解耦改造点，并在 `specs/im/web-chat-ux.md` 与 `specs/im/ios-client.md` 同步更新 `Scenario: 自动同步同一账号的最新卡片草稿`。

---

#### `R1-W5` [WARNING] 气泡侧失败态布局与「重新编辑」草稿回填/冲突确认交互未收口，存在跨端分歧与暴露内部 mention XML 风险

- **位置**：[design.md](design.md) 关键决策 4/5（L114-119）、接口与数据流 §2（L143）、§5（L209-216）。
- **证据**：
  1. **「重新编辑」回填内容未定义 mention 与附件处理**：`MessagePane` 输入框存可见 `@DisplayName` + `draftMentions` 元数据（`message-pane.tsx:207-210`），而 wire `text` 存 `<mention type="user" target_id="..." />` XML。设计 §2 只笼统写了 `text / displayDraft`，未明确 Web 回填时需同步恢复 `draft` 与 `draftMentions`（否则用户点「重新编辑」后若再次发送，`@提及` 会退化为纯文本或直接暴露 XML），也未明确带附件的不可重试失败消息点「重新编辑」时已就绪附件是同步回填待发区还是仅回填文字。
  2. **草稿覆盖确认交互未跨端收口**：设计仅写「已有草稿时显式确认替换或取消」，未明确 Web（复用 `chat-workspace-page.tsx:1904` 既有确认模式或轻量弹窗）与 iOS（原生 `.confirmationDialog` / `.alert`）的确认机制及判断条件（不仅草稿正文非空，已有待发附件/上传中附件时也应视为存在未发送草稿，参照 `chat-workspace-page.tsx:1903` 与 `ChatStore.swift:457-460`）。
  3. **右对齐气泡侧失败状态与操作布局未明确**：用户在 iPhone 窄屏（375px）和桌面侧栏/话题窄列中发出短消息（「好」）或图片消息失败时，失败图标、简短原因文案与「重试 / 删除」（或「重新编辑 / 删除」）操作如何摆放（例如：气泡左侧紧贴克制状态图标——超时前静默、>300ms 轻量转圈、失败为红叹号，气泡下方紧跟紧凑一行原因 + 低权重文字/胶囊按钮，避免把文字挤进气泡同行导致窄屏正文被压成竖条），以及点击「删除」是否直接移除不弹二次确认、侧栏/列表行红叹号相对未读徽章与时间的固定槽位，均需在设计中简洁定稿以保证 Web/Desktop/iOS 视觉协调与自明性。
- **未修后果**：两端实施者各自发挥导致视觉语言与交互行为不一致；窄屏短消息或长错误原因（如 `interaction_background_too_large`）挤爆气泡排版；「重新编辑」丢失 `@提及` 语义或覆盖用户正在上传的附件草稿。
- **修订要求**：在 [design.md](design.md) §5 增加简明的跨端交互与布局约定，收口上述三项决定（不需另建 HTML 原型）。

---

### Recommendations（可选改进，不阻断）

- **`R1-R1`**：在 Runbook for Reviewer 中补充隔离 E2E 验收的测试账号/会话来源及弱网/回包丢失模拟方式（例如明确在 `./scripts/e2e-up.sh` 隔离栈内注册测试账号或使用既有用例，通过 Playwright `page.route` 模拟延迟/504/回包丢失与断网，避免实施与产品 reviewer 各自摸索）。
- **`R1-R2`**：设计中明确 Web 端 `optimistic-send-store.ts` 的账号/撤权清理钩子接入既有 `forgetComposerUser` / `forgetComposerConversation`（`composer-draft-store.ts:267-299`）与 `useAuthStore` 变更监听，避免再维护一套容易遗漏的退登/换号清理入口。
- **`R1-R3`**：在 Web 端 `send-attempt-store.ts` 升级多条支持时，注明对既有单测 `send-attempt-store.test.ts` 与 `message-pane-send-attempt.test.tsx` 中「写新项停用旧 `retryable`」旧断言的迁移更新计划，减少 M1 实施返工。


---

### Author Resolutions

- **`R1-C1`**: `accepted` — 已核实 `src/IM/ios/NanoIM/Storage/ChatRepository.swift:174-223` 当前已注册至 `v11_thread_reply_text`（`schema.version = '11'`）。已在 `design.md` 全文（现状分析、五端对齐矩阵、架构图、接口 §2、§5、风险与回退、一次性部署迁移、Milestones M2）统一更正为 GRDB `v12_pending_sends_outbox`（从 `v11` 升级、`schema.version = '12'`），并补充 `updatePendingFailure` 写回方案。
- **`R1-C2`**: `accepted` — 已核实 `apps/im-server/src/messaging.ts:256-264`、`threads.ts:306` 与 `message-attempts.ts:50`。已在 `design.md` 关键决策 4、接口 §4 错误分流矩阵与 M1/M2 退出标准补全 `409 conversation_dissolved`、`403 agent_private / agent_project_restricted`、`404` 多义消歧（`conversation_id not found` vs `reply target not found` / `resource not found` / `thread root not found`）及 `409 message_attempt_conflict`。
- **`R1-C3`**: `accepted` — 已核实 `chat-api.ts:132-159` 与 `auth-fetch.ts:74,86`。已在 `design.md` 现状分析、关键决策 3、接口 §5 与 M1 退出标准明确：移除 `createMessage` 内建隐式二次 `send()` 并保留结构化 `{ status, code, detail }`；`authFetch` 两处 `forceRefreshSession()`（`offline_cached` 与 `401`）均绑定 `init?.signal`；Web 卡片读写/刷盘与 iOS `InteractionDraftCoordinator.flush` 均纳入 8s 超时边界。
- **`R1-W1`**: `accepted` — 已核实 `chat-workspace-page.tsx:581-588` 与 `ChatStore.swift:60-64`。已在 `design.md` 关键决策 4、接口 §3 时序图、§4 与 M1/M2 退出标准补充私聊发送-离开屏障（延后 `discardOnLeave` / `interactionDrafts.leave` 直至已在途私聊发送出队），并明确失败重试的「曾 POST 先核对 → 未落库再私聊刷盘 + POST」顺序。
- **`R1-W2`**: `accepted` — 已核实 Web `personal-agent-entry.tsx` 与 iOS `ChatListView.personalRow` 独立于普通会话列表渲染。已在 `design.md` 现状分析、五端对齐矩阵、§5、M1/M2 退出标准及 `specs/im/web-chat-ux.md`、`specs/im/ios-client.md` 同步纳入置顶 PA 入口红叹号失败标识。
- **`R1-W3`**: `accepted` — 已核实 `message-records.ts:229-266`、`im-user-events.ts`、`chat-types.ts` 与 `chat-stream-reducer.ts`。已在 `design.md` 现状分析、关键决策 1、接口 §1 与 M1 退出标准补齐 `historySummary()` 查列 + non-enumerable 字段零 N+1 透传给 `senderView()`、`!sender_source_id` 排除外部镜像、`validateCanonicalUserStreamEvent` 类型校验、`chat-types.ts`/`liveMessage()` 透传及 `conversation_events` 写入/回放剥离。
- **`R1-W4`**: `accepted` — 已在 `design.md` 关键决策 2/5、接口 §2/§5、风险与回退及 M2 退出标准补充独立尾段本地入队序不变量、iOS `ChatStore.consume` 原位收敛本人 `message.created` 到主聊与 `ThreadReplyWindow`（不触发 `threadRevision += 1` 整页重载）、`ThreadView` 已打开话题断网保持输入框可用、`ChatRepository.pendingAttempts()` 按 `created_at ASC, rowid ASC` 排序与解除 `drafts` 表耦合；并同步修订 `specs/im/web-chat-ux.md`、`specs/im/ios-client.md` 的 `Scenario: 自动同步同一账号的最新卡片草稿` 以及 `specs/im/conversations-messages.md` 的跨端概述句。
- **`R1-W5`**: `accepted` — 已在 `design.md` 关键决策 5、接口 §2/§5 补充跨端共享交互与布局约定：右对齐气泡左侧固定 18–20px 状态槽 + 气泡下方右对齐紧凑失败原因与操作行、删除零确认直删、「重新编辑」同步恢复 Web `draft` + `draftMentions` 及有效附件、草稿冲突包含待发/上传中附件（Web 确认弹窗 / iOS `.confirmationDialog`）、以及列表与 PA 行预览前缘红叹号槽位。
- **`R1-R1`**: `accepted` — 已在 `design.md` Runbook for Reviewer 补充隔离 E2E 测试账号建立与 Playwright `page.route` 慢网/超时/丢包/错误码模拟方式。
- **`R1-R2`**: `accepted` — 已在 `design.md` 现状分析、§5 与 M1 退出标准明确 Web `optimistic-send-store.ts` 接入既有 `forgetComposerUser` / `forgetComposerConversation` 与 `useAuthStore` 变更订阅。
- **`R1-R3`**: `accepted` — 已在 `design.md` 现状分析与 M1 退出标准注明同步迁移 `send-attempt-store.test.ts` 与 `message-pane-send-attempt.test.tsx` 中旧单槽 `retryable=false` 断言。


---

## Round 2

### Metadata

- **reviewer**: `change-design-reviewer` (independent Gate 2 subagent)
- **target**: `docs/changes/feat-874-optimistic-message-send`（[design.md](design.md)、[conversations-messages.md](specs/im/conversations-messages.md)、[web-chat-ux.md](specs/im/web-chat-ux.md)、[ios-client.md](specs/im/ios-client.md)）
- **review_mode**: `delta`
- **mode_reason**: 本轮由同一 reviewer 延续 Round 1 已核实代码基线执行复审；核心需求边界、五端处置结论、架构红线、技术路线与 M1/M2 垂直里程碑拆分未发生结构性变化，改动聚焦于逐条关闭 Round 1 的 3 CRITICAL / 5 WARNING / 3 Recommendations 及其波及的接口细节、delta-spec 与退出标准，适合 `delta` 模式核验所有修订与新增耦合点。
- **started_at**: `2026-12-05T16:04:35Z`
- **completed_at**: `2026-12-05T16:06:22Z`
- **duration**: `~1m47s`

### Verdict

**Approved** — `0 CRITICAL` / `0 WARNING` / `0 Recommendations`

所有 Round 1 提出的 3 CRITICAL、5 WARNING 与 3 Recommendations 均已完整关闭，未引入新的接口矛盾、竞态缺口或文档一致性问题，Gate 2 准予放行进入 M1 / M2 实施阶段。

### Coverage 与证据

#### 本轮 Delta 复核范围

1. **[design.md](design.md) 全文增量核对**（现状分析、五端对齐矩阵、架构图、关键决策 1–5、接口与数据流 §1–§5、审查安排、契约层增量、风险与回退、一次性部署迁移、Runbook for Reviewer、Milestones M1/M2）：逐项对照 Round 1 已核实的后端/前端/iOS 源码行为，核实没有遗留旧表述（如残留 `v7` 或旧单槽/隐式二次 POST 假设），且新增机制（`hasPosted` 内存态与重启默认 `true`、私聊发送-离开屏障、404 多义与 `422 thread root is not available` 分流、`ThreadView.writable` 保留已打开话题离线可写、右对齐气泡失败态与「重新编辑」冲突确认）前后一致无自相矛盾。
2. **三份 Delta-Spec 核对**（[conversations-messages.md](specs/im/conversations-messages.md)、[web-chat-ux.md](specs/im/web-chat-ux.md)、[ios-client.md](specs/im/ios-client.md)）：核实新增与修改的 Requirement/Scenario 与 `design.md` 一致，尤其是跨端适用说明、置顶 PA 失败标识、私聊发送-离开屏障、409/403 只读与失权分流、以及 `Scenario: 自动同步同一账号的最新卡片草稿` 的同步修订（`多卡背景过大时恢复` 中的「不新增附带选择、Detach 或确认弹窗」语义范围限定于背景过大恢复，与「重新编辑」草稿覆盖确认无冲突）。
3. **自动校验执行**：
   - `./scripts/docs-check` → 通过（`243 maintained Markdown sources, 75 required routes`）
   - `python3 scripts/check_platform_parity.py --changed-files docs/changes/feat-874-optimistic-message-send/design.md --head-ref unit/feat-874-optimistic-message-send` → 通过

#### 保留沿用范围（`retained_from: Round 1`）

- 架构红线与包边界合规性（`AGENTS.md` / `SPEC.md`，IM 与客户端仅依赖 `@nano/product-contracts`，不引入第二套 Agent Loop 或跨包越界依赖）— `retained_from: Round 1`（本轮未新增跨包依赖）。
- 非 Context / 非内置 Skills 变更判定（不修改模型可见上下文链路与 `packages/personal-assistant/assets/skills/`）— `retained_from: Round 1`（本轮未触及）。
- 一次性部署迁移判定（无服务端数据库或线上迁移步骤）— `retained_from: Round 1`（iOS GRDB 变更为客户端本地库自动迁移，已在 §5 与一次性部署迁移中一致更正为 `v12`）。
- 五端对齐矩阵处置结论（Web `native-sync`、Desktop macOS/Windows `shared`、iOS `native-sync`、Node `platform-exempt`）与轻量交互约定无需独立 HTML 原型判定 — `retained_from: Round 1`。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核验证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` | [design.md](design.md) L27、L45、L50、L59、L76、L142–L152、L163、L228、L257–L258、L262、L281 全文已统一更正为从现行 `v11_thread_reply_text` 升级注册 GRDB `v12_pending_sends_outbox`（`schema.version = '12'`）、幂等补充 `thread_root_message_id` 与 `failure_kind`、新增 `updatePendingFailure` 解决既有 `INSERT OR IGNORE` 写回缺陷，且 M2 退出标准纳入 `v11 → v12` 迁移单测。 | `closed` |
| `R1-C2` | `accepted` | [design.md](design.md) 关键决策 4（L115–L116）、§4 错误分流矩阵（L205–L217）与 M1/M2 退出标准（L280–L281），以及 [web-chat-ux.md](specs/im/web-chat-ux.md)（L22–L23）与 [ios-client.md](specs/im/ios-client.md)（L21）已完整覆盖 `409 conversation_dissolved`、`403 agent_private / agent_project_restricted`、`404` 多义消歧（`conversation_id not found` vs `reply target not found` / `resource not found` / `thread root not found`）、`422 thread root is not available` 与 `409 message_attempt_conflict`。 | `closed` |
| `R1-C3` | `accepted` | [design.md](design.md) L17–L19、关键决策 3（L112–L113）、§5（L222）与 M1 退出标准（L280）已明确移除 `createMessage` 内建隐式二次 `send()` 并保留结构化 `{ status, code, detail }`、`authFetch` 的 `offline_cached`（L74）与 `401`（L86）两处 `forceRefreshSession()` 均绑定 `init?.signal`，且 Web/iOS 卡片读写/刷盘均纳入 8s 超时边界。 | `closed` |
| `R1-W1` | `accepted` | [design.md](design.md) L20、L26、关键决策 4（L116）、§2 `hasPosted`（L151）、§3 时序图（L168–L170、L178–L180、L196–L198）、§4（L210）、M1/M2（L280–L281）与两份客户端 delta-spec（[web-chat-ux.md](specs/im/web-chat-ux.md) L45–L46、[ios-client.md](specs/im/ios-client.md) L51–L52）已补齐私聊发送-离开屏障与「曾 POST 先核对 → 未落库再重新刷盘卡片 + POST」重试序。 | `closed` |
| `R1-W2` | `accepted` | [design.md](design.md) L23、L28、L56、L59、L87、L209、L225、L230、L237、L244、L272、M1/M2（L280–L281）及 [web-chat-ux.md](specs/im/web-chat-ux.md)（L10、L26–L27）、[ios-client.md](specs/im/ios-client.md)（L10、L22–L23）均已同步覆盖 Web `personal-agent-entry.tsx` 与 iOS `ChatListView.personalRow` 置顶 PA 入口红叹号标识。 | `closed` |
| `R1-W3` | `accepted` | [design.md](design.md) L12、L15、L23、关键决策 1（L104–L106）、§1（L128–L138）、M1（L280）与 [conversations-messages.md](specs/im/conversations-messages.md)（L30）已补全 `historySummary()` + `projectMessage()` non-enumerable 零 N+1 透传给 `senderView()`、`!sender_source_id` 排除外部镜像、`im-user-events.ts` 校验、`chat-types.ts` / `liveMessage()` 透传与 `gateway.ts` 推送/回放剥离。 | `closed` |
| `R1-W4` | `accepted` | [design.md](design.md) L27–L28、关键决策 2/5（L108–L110、L118–L119）、§2（L150）、§5（L224、L228–L229）、风险 2（L256）与 M1/M2（L280–L281）已补齐独立尾段本地入队序不变量、iOS `ChatStore.consume` 原位收敛（不触发 `threadRevision += 1` 整页重载）、`ThreadView` 已打开话题断网保持输入可用、`ChatRepository` `ORDER BY created_at ASC, rowid ASC` 与 `drafts` 表解耦；三份 delta-spec 已同步修订 `Scenario: 自动同步同一账号的最新卡片草稿` 及跨端概述句。 | `closed` |
| `R1-W5` | `accepted` | [design.md](design.md) 关键决策 5（L118–L119）、§2（L147）、§5 跨端共享交互与布局约定（L231–L237）、M1/M2（L280–L281）及客户端 delta-spec（[web-chat-ux.md](specs/im/web-chat-ux.md) L21、[ios-client.md](specs/im/ios-client.md) L21）已完整收口右对齐气泡左侧 18–20px 状态槽与下方紧凑次级行、删除零确认、「重新编辑」恢复 `draft` + `draftMentions` 与有效附件、含待发/上传中附件的草稿冲突确认及列表/PA 红叹号固定槽位。 | `closed` |
| `R1-R1` | `accepted` | [design.md](design.md) Runbook for Reviewer（L272）已补充隔离 E2E 账号/会话建立方式与 Playwright `page.route` 慢网、超时、回包中断、504/409/404 与离线模拟路径。 | `closed` |
| `R1-R2` | `accepted` | [design.md](design.md) L22、§5（L223）与 M1 退出标准（L280）已明确 Web `optimistic-send-store.ts` 接入既有 `forgetComposerUser` / `forgetComposerConversation` 与 `useAuthStore` 变更订阅。 | `closed` |
| `R1-R3` | `accepted` | [design.md](design.md) L21 与 M1 退出标准（L280）已注明同步迁移 `send-attempt-store.test.ts` 与 `message-pane-send-attempt.test.tsx` 中的旧单槽 `retryable=false` 断言。 | `closed` |

### Issues

无。

### Recommendations

无。
