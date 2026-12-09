# feat-874: 即时乐观上屏与跨端一致的非阻塞消息发送 — 技术方案

> 对齐: [spec.md](spec.md)

## Changelog

## 现状分析

### 涉及范围

- **共享契约层**：
  - `packages/product-contracts/src/chat.ts`、`packages/product-contracts/src/im-chat-http.ts`、`packages/product-contracts/src/im-user-events.ts`：定义 `ChatMessage` 与 `message.created` 事件的 optional 发送者专用去重字段 `client_idempotency_key`，并在 `validateCanonicalUserStreamEvent` 中校验该字段类型（`undefined` 或非空 `string`）。
  - `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`：由 `pnpm exec tsx scripts/generate-client-contracts.ts` 同步生成，供 iOS 运行时 HTTP 校验。
- **IM 服务端**：
  - `apps/im-server/src/message-records.ts`、`apps/im-server/src/gateway.ts`：在 `historySummary()` SQL 与 `projectMessage()` 中查出 `caller_idempotency_key`（经 non-enumerable 字段透传避免 N+1 查询），在 `senderView()` 与 `message.created` 落库/实时推送/断线回放中，仅为原真人发送者回显普通发送的 `client_idempotency_key`（排除 `shadow:` / `interaction:` 内部键及带 `sender_source_id` 的外部渠道镜像，且绝不暴露给其他成员）。
- **Web / Desktop 共享前端**：
  - `src/IM/frontend/src/features/auth/auth-fetch.ts`、`src/IM/frontend/src/features/chat/chat-api.ts`、`src/IM/frontend/src/features/chat/interaction-background.ts`：
    - 移除 `createMessage` 内部隐式二次 `send()`，改为支持调用方 `signal` / 默认超时（发送 15s、核对 8s、卡片读/存 8s），并在错误对象上完整保留结构化 `{ status, code, detail }`；
    - `authFetch` 的 `offline_cached` 启动刷新分支（L74）与 `401` 刷新分支（L86）同步响应 `init?.signal` 中止；
    - `interaction-background.ts` 增加私聊在途发送屏障，避免发送后立刻切会话时 `discardOnLeave` 抢跑清除未消费背景。
  - `src/IM/frontend/src/features/chat/components/send-attempt-store.ts`：去掉“写新项时停用旧 `retryable`”的单槽假设，支持同会话主聊与各话题多条记录并存、失败态写回（`failureKind` / `errorMessage`）、恢复可读 `displayDraft` + `draftMentions` 与全账号失败会话枚举；同步更新 `send-attempt-store.test.ts` 与 `message-pane-send-attempt.test.tsx` 中旧单槽断言。
  - 新增前端出站发送队列控制器（`src/IM/frontend/src/features/chat/optimistic-send-store.ts`）：持有跨会话/话题的 0ms 乐观消息状态、按 `(conversationId, threadRootMessageId)` 隔离的串行队列、300ms 静默窗、超时先核对再判败、重试/删除/重新编辑，并接入既有 `forgetComposerUser` / `forgetComposerConversation` 与 `useAuthStore` 退登/换号清理钩子。
  - `src/IM/frontend/src/features/chat/chat-types.ts`、`chat-workspace-page.tsx`、`chat-stream-reducer.ts`、`components/message-pane.tsx`、`components/thread-column.tsx`、`components/conversation-sidebar.tsx`、`components/personal-agent-entry.tsx`：透传 `client_idempotency_key`，接入非阻塞发送、主聊/话题尾段乐观气泡合并与原位无闪烁替换、气泡侧状态/操作控件，以及普通会话行与置顶 PA 入口的轻量失败红叹号。
  - `src/IM/frontend/src/i18n/locales/{zh,en}.json`：补齐失败原因、重试/删除/重新编辑及草稿覆盖确认的中英文文案。
- **原生 iOS 客户端**：
  - `src/IM/ios/NanoIM/Client/Session.swift`、`Transport.swift`、`IMClient.swift`、`Features/Chat/ChatAPI.swift`、`Features/Chat/InteractionDraftCoordinator.swift`：支持按请求覆盖 `timeoutInterval`（发送 15s / 核对 8s / 卡片保存 8s），将 `sendThread` 统一纳入 `Idempotency-Key` 与冻结请求体路径，并在 `InteractionDraftCoordinator` 增加私聊在途发送屏障。
  - `src/IM/ios/NanoIM/Storage/ChatRepository.swift`、`Features/Chat/ChatModels.swift`、`Features/Chat/SendAttemptStore.swift`：新增 GRDB **`v12`** 迁移（`v12_pending_sends_outbox`，从现行 `v11_thread_reply_text` 升级并将 `schema.version` 置为 `'12'`），幂等补充 `thread_root_message_id TEXT` 与 `failure_kind TEXT` 列（`created_at` 与 `last_error` 列已存在），补充 `updatePendingFailure`（修复既有 `INSERT OR IGNORE` 无法更新失败状态的问题），将 `pendingAttempts()` 排序改为 `ORDER BY created_at ASC, rowid ASC`，并解除 `pending_sends` 与 `drafts` 表的旧双向覆盖耦合。
  - `src/IM/ios/NanoIM/Features/Chat/ChatStore.swift`、`ConversationView.swift`、`ThreadView.swift`、`ChatMessageView.swift`、`ChatListView.swift`（含普通会话行与置顶 `personalRow`）：解除输入框与 `pending`/`sending` 绑定，接入按 `(conversationID, threadRootID)` 串行队列、0ms 主聊/话题乐观气泡、`consume` 本人 `message.created` 原位收敛（避免触发 `threadRevision += 1` 整页重载）、300ms 静默窗、失败操作按钮与重新编辑草稿确认、列表及 PA 置顶行红叹号标记，以及冷启动只读核对恢复。

### 既有约束

- **架构边界**（`AGENTS.md` / `SPEC.md`）：IM 与客户端仅依赖 `@nano/product-contracts`，不反向依赖 PA/Node/DSH；不新增第二套消息协议或第二套持久化机制。
- **权限与幂等安全不变量**（`docs/specs/im/conversations-messages.md`、`ios-client.md`、`desktop-client.md`）：
  - 任何重试必须沿用原始 `Idempotency-Key` 与冻结快照（正文、附件、引用、话题根），防止重复交办 Agent。
  - 重启/刷新恢复只能执行只读幂等核对，绝不自动发起 `POST` 重发。
  - 退登、切换账号、切换服务或收到明确权限/解散终止响应时，必须立即停止展示并清理对应本地未发记录，迟到响应不得污染新上下文。
  - 私聊 `interaction_background` 仍由服务端按一次性消费语义判定，客户端不得自行组装或截断背景；普通发送前需先刷出本端未保存卡片改动。
- **不改变模型可见上下文或随包内置 Skills**：Agent 仅在服务端消息落库后按既有 relay 链路接收输入，本 unit 无 Context 生命周期变化，也不触及 `packages/personal-assistant/assets/skills/`。

### 可复用能力

- **IM 服务端幂等存储与查询**（`apps/im-server/src/messaging.ts`、`message-attempts.ts`）：**直接复用**。`POST /im/v1/conversations/:id/messages` 与 `GET /im/v1/conversations/:id/message-attempts/:key` 已同时支持主消息、引用回复与 `thread_root_message_id`，无需新增 HTTP 端点。
- **IM 服务端 `senderView()`**（`apps/im-server/src/message-records.ts`）：**扩展复用**。创建、核对、历史摘要/全文、详情、话题读路径均经过 `senderView(message, viewerId)`，天然适合按发送者身份投影 `client_idempotency_key`。
- **Web IndexedDB `im-message-attempts` (`attempts` store)**（`chat-local-db.ts`、`send-attempt-store.ts`）：**升级复用**。现有主键 `['userId', 'conversationId', 'key']` 及索引 `conversation`、`user` 天然支持同会话多条与跨会话枚举。
- **iOS SQLite `pending_sends`（当前 schema `v11`）与 `SendAttemptStore` 降级层**（`ChatRepository.swift`、`SendAttemptStore.swift`）：**升级复用**。`pending_sends` 主键 `(conversation_id, source_message_id, attempt_key)` 与 `created_at`/`last_error`/`reply_json` 列已存在，经 `v12` 增量加列即可支持主聊与话题多条并存。
- **Desktop WebView 共享前端与服务隔离**（`desktop-context.ts`）：**直接复用**。`desktopScopedKey('im-message-attempts')` 已按 `imOrigin` 隔离本地存储，Desktop macOS/Windows 自动继承全部前端能力。

### 相关历史

- `feat-867-desktop-read-history`、`feat-868-ios-crewden-ui-polish`、`bugfix-863-chat-offline-preservation`、`perf-872-ios-thread-reading`：已建立 Web/Desktop/iOS 的离线缓存阅读、话题分页、iOS `v11_thread_reply_text` 与本地存储隔离边界；本 unit 的本地乐观气泡在融合进主时间线与话题时间线时，不得破坏既有离线只读提示、历史分页锚点与滚动跟随策略。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| `Web` | `native-sync` | 改造 `src/IM/frontend/src/**` 主聊与话题发送队列、乐观气泡渲染、请求超时、IndexedDB 多条持久化、侧栏与 PA 置顶行失败标记；协同扩展 `packages/product-contracts` 与 `apps/im-server` 回显 `client_idempotency_key` | M1：Vitest 单元/集成测试 + 隔离 E2E 真实浏览器验收 |
| `Desktop (macOS)` | `shared` | Crewden Desktop macOS 主窗口直接运行 `src/IM/frontend` 产物并共享 `desktopScopedKey` 存储隔离与重载恢复链路，不涉及 Rust 原生宿主协议变更 | M1：复用 Web 共享前端验证 + Desktop 存储隔离/重载单测回归 |
| `Desktop (Windows)` | `shared` | Crewden Desktop Windows 主窗口直接运行 `src/IM/frontend` 产物并共享 `desktopScopedKey` 存储隔离与重载恢复链路，不涉及 Windows 宿主原生变更 | M1：同 Desktop (macOS) 共享前端验证与回归 |
| `iOS` | `native-sync` | 原生 SwiftUI 客户端非 WebView 复用；同步改造 `src/IM/ios/NanoIM/**` 的 `ChatStore`、`ConversationView`、`ThreadView`、`ChatMessageView`、`ChatListView`（含 `personalRow`）、`ChatAPI`、`Transport`、`InteractionDraftCoordinator` 与 `ChatRepository` `v12` 迁移，补齐主聊与话题的 0ms 乐观发送与失败恢复 | M2：`NativeHTTPValidation.js` 契约校验 + Swift 单元/集成测试 + iOS 模拟器交互验证 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 后台 Node/Gateway 仅在 IM 服务端持久化消息后经既有 `relay_tasks` 消费，不参与客户端输入、乐观上屏或本地重发队列 | 无（CI 既有 `apps/node` 回归不破坏即可） |

## 架构总览

Before：用户点击发送 → 输入框立刻锁定 → 组件内串行 `await` 卡片保存、本地存储写入与无超时 HTTP → 仅在 HTTP 成功后清空草稿并插入正式消息；失败时停留在输入框内阻塞后续输入。

After：将“输入框草稿编辑”与“消息出站投递队列”彻底解耦。点击发送瞬间冻结快照、写入统一出站状态机（Outbox Store）、0ms 清空输入框并在目标时间线独立尾段渲染乐观气泡；后台按 `(conversationId, threadRootMessageId)` 维度以串行队列逐条持久化、完成必要的私聊卡片保存（带离开屏障保护）、执行带超时的单次 `POST` 与先核对再判败收敛；HTTP 响应、WS `message.created` 回声或历史拉取任一先到，均按 `client_idempotency_key` 无闪烁原地替换乐观气泡。

```mermaid
flowchart LR
  subgraph Composer["输入层（永不因发消息锁框）"]
    MC["主聊天框 / 话题回复框"]
  end

  subgraph Outbox["统一出站队列 Outbox Store（Web 共享前端 / iOS 原生同构）"]
    Q["按 (conversationId, threadRootId) 串行队列"]
    DB["本地持久层（Web IDB / iOS SQLite v12 pending_sends）"]
    W["投递执行器：卡片刷盘 8s → 单次 POST 15s → 超时/5xx 核对 8s"]
  end

  subgraph Server["IM 服务端（单真相源）"]
    API["POST /messages & GET /message-attempts/:key"]
    WS["WS message.created（仅向原发送者回显 client_idempotency_key）"]
  end

  subgraph View["渲染层（主时间线 / 话题流 / 会话列表 + PA 置顶行）"]
    TL["已确认时间线 + 独立尾段乐观/失败气泡（300ms 静默窗）"]
    SB["会话行与置顶 PA 行轻量失败红叹号"]
  end

  MC -- "0ms 冻结并清空草稿" --> Q
  Q -- "0ms 渲染尾段" --> TL
  Q -- "失败摘要" --> SB
  Q <--> DB
  Q --> W
  W --> API
  API --> WS
  API -- "201 + client_idempotency_key" --> Q
  WS -- "echo + client_idempotency_key" --> Q
  Q -- "原位收敛 / 失败恢复" --> TL
```

## 关键决策

1. **服务端仅向原真人发送者回显普通发送的 `client_idempotency_key`，彻底消除 WS 回声、历史摘要刷新与 HTTP 响应竞态导致的双气泡闪烁。**
   - 理由：IM 服务端在 `POST /messages` 返回前已广播 `message.created`，且主聊天读取走 `listMessages?view=summary`（`historySummary()`）。在 `historySummary()` 与 `projectMessage()` 中查出 `caller_idempotency_key` 并经 non-enumerable 字段透传给 `senderView()`（零 N+1 查询），仅当 `viewerId === sender_user_id`、`sender_type === 'user'`、`!sender_source_id` 且非 `shadow:` / `interaction:` 前缀时附加可选字段 `client_idempotency_key`；WS 落库事件携带该字段并在 `gateway.ts` 实时推送与断线回放时对非发送者剥离。对旧服务端缺省该字段时退回按 HTTP 返回的 `message.id` 映射收敛。
   - 拒绝备选：仅靠 `(content, attachments, created_at)` 启发式匹配（无法区分短时间内发送的相同正文）；在 `senderView()` 内逐条查库（50 条历史页引入 N+1 查询）。

2. **按 `(conversationId, threadRootMessageId ?? null)` 划分独立串行投递队列，未确认/失败气泡固定作为独立尾段按本地入队序渲染，任一条失败立即移出队头。**
   - 理由：主聊天与话题、不同会话互不阻塞；同时间线连发 M1 → M2 → M3 时 0ms 按序上屏、后台串行落库，确保 Agent 上下文与私聊一次性 `interaction_background` 顺序正确；一旦 M1 失败立即移出队头放行 M2。将未确认/失败气泡固定渲染在权威已确认消息之后的独立尾段（按本地入队序 `enqueueSeq` / `created_at ASC, rowid ASC`），彻底规避本机时钟快慢于服务端导致的气泡插入历史中间或收敛剧烈跳位；仅在服务端确认后才以权威 `created_at` 并入已确认时间线。
   - 拒绝备选：同会话全并发 POST（顺序与私聊背景竞态）；把本地 `createdAt` 与服务端 `created_at` 混排（时钟漂移设备会错位跳动）。

3. **统一请求超时口径（发送 15s、幂等核对 8s、私聊卡片刷盘 8s）与「单次 POST → 单次核对 → 判败」编排，彻底移除 Web 隐式二次 POST 并闭合 `authFetch` 全部刷新等待漏口。**
   - 理由：移除 `chat-api.ts:151-159` 在 `createMessage` 内部捕获错误后自动执行 `lookup + 第二次 send()` 的旧逻辑（否则一次超时变成 15s + 8s + 15s = 38s），统一交由 Outbox 编排单次带超时 POST（15s）→ 单次带超时核对（8s）→ 判败；非目标的卡片显式 `SendToChat` 也受单次 15s 超时保护。`authFetch` 在 **`offline_cached` 启动刷新（L74）**与 **`401` 刷新（L86）**两处 `forceRefreshSession()` 等待均监听 `init?.signal`；Web `saveInteractionDraft`/`readInteractionDraft`/`beginSend` 与 iOS `InteractionDraftCoordinator.flush` 均执行 8s 超时边界。

4. **按服务端真实 `(status, code, detail)` 严格分流错误，保护私聊只读/群解散与可写 404 不被误关，并建立私聊发送-离开屏障防背景丢失。**
   - 理由：后端群解散返回 `409 conversation_dissolved`、私聊收紧只读返回 `403 agent_private / agent_project_restricted`（保留历史只读而不强删会话）、`404` 存在 `conversation_id not found`（失权）与 `reply target not found` / `thread root not found` / `resource not found`（可写会话内业务错误）多义性、同键不同载荷返回 `409 message_attempt_conflict`。同时，用户在私聊改完卡片后立即发 M1 并 0.5 秒内切会话时，由私聊发送屏障把 `discardOnLeave` / `interactionDrafts.leave` 排在已入队 M1 的卡片刷盘与 POST 之后执行，确保 M1 不会丢失卡片背景；对未落库的私聊失败气泡点击「重试」时先核对（曾发起过 POST 的项），确认未落库后必须重新刷盘卡片再 POST。

5. **采用「300ms 静默窗 + 稳定视觉 Key + 统一窄屏失败态排布」确保 Web / Desktop / iOS 视觉一致与零闪烁收敛。**
   - 理由：快网 <300ms 内完成发送不闪现加载圈，超过 300ms 仍在途才在右对齐气泡左侧固定槽位展示克制加载指示；失败态在左侧槽位显示红叹号，气泡正下方紧跟紧凑次级行展示本地化原因与「重试 / 删除」或「重新编辑 / 删除」（避免挤占窄屏气泡正文宽度）。Web 端复用 `visualKey`（`message.id → client_idempotency_key`），iOS 端在 `ChatStore.consume` 直接将本人 `message.created` 原位收敛至主聊/话题 `ThreadReplyWindow`（不触发 `threadRevision += 1` 整页重载）。

6. **按平台族拆分为 M1（契约 + 服务端 + Web/Desktop）与 M2（原生 iOS）两个垂直里程碑。**
   - 理由：M1 与 M2 触及完全独立的代码库与构建测试链，且 M2 消费 M1 生成的 `NativeHTTPValidation.js` 与 `client_idempotency_key` 契约；两段分别交付完整端到端用户体验，不按数据层/UI 横切。

## 接口与数据流

### 1. 共享契约增量（`@nano/product-contracts` & `apps/im-server` & 前端/iOS 透传）

- **Schema 与校验**：
  - `packages/product-contracts/src/chat.ts`、`im-chat-http.ts`：`ChatMessage` 新增可选字段 `client_idempotency_key?: string`。
  - `packages/product-contracts/src/im-user-events.ts`：`validateCanonicalUserStreamEvent` 在 `message.created` / `message.reconciled` 分支校验 `payload.client_idempotency_key === undefined || isText(payload.client_idempotency_key)`。
  - 运行 `pnpm exec tsx scripts/generate-client-contracts.ts` 同步生成 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`。
- **服务端零 N+1 发送者投影与 WS 隔离**（`apps/im-server/src/message-records.ts`、`gateway.ts`）：
  - 定义判断函数 `isClientOrdinaryIdempotencyKey(m)`：`m.sender_type === 'user' && !m.sender_source_id && Boolean(m.caller_idempotency_key) && !m.caller_idempotency_key.startsWith('shadow:') && !m.caller_idempotency_key.startsWith('interaction:')`。
  - `historySummary()` SQL 与 `message()` 查询均选出 `caller_idempotency_key`；`projectMessage()` 将满足上述条件的键以 non-enumerable 符号属性挂在消息对象上（不改变常规 JSON 序列化输出），`senderView(message, viewerId)` 仅在 `viewerId === message.sender_user_id` 时将其投影为可枚举字段 `client_idempotency_key`，避免任何 N+1 查询。
  - `insert()` 写入 `conversation_events` 的 `message.created` 载荷在满足 `isClientOrdinaryIdempotencyKey` 时携带 `client_idempotency_key`；`gateway.ts` 在实时推送和 `replay()` 向每个客户端帧写入前，若 `recipientUserId !== frame.data.sender_user_id`，删除 `client_idempotency_key` 后再发出。
- **客户端透传**：
  - Web：`chat-types.ts`（`Message` 与 `WsEvent`）新增 `client_idempotency_key?: string`；`chat-stream-reducer.ts` 的 `liveMessage()` 透传 `ev.client_idempotency_key`。
  - iOS：`ChatMessage` 模型新增 `var client_idempotency_key: String?`；`ChatStore.consume` 解析 `message.created` 时透传并用于原位收敛。

### 2. 本地出站数据模型（Web / iOS 同构）

| 字段 | 含义 | Web/Desktop 存储（IndexedDB `attempts`） | iOS 存储（SQLite `v12` `pending_sends`） |
|---|---|---|---|
| `key` | 不可变 UUID v4（`Idempotency-Key` 与乐观项 ID） | 主键第三段 `key` | 主键第三段 `attempt_key` |
| `conversationId` | 所属会话 ID | `conversationId` | `conversation_id` |
| `threadRootMessageId` | 所属话题根 ID（主聊为空） | `threadRootMessageId?: string` | `thread_root_message_id TEXT`（`v12` 新增） |
| `text` / `displayDraft` | 冻结 wire 正文与可读草稿（Web 同步存 `draftMentions`） | `text` + `displayDraft` + `draftMentions` | `request_body`（冻结 wire JSON）+ `content`（可读展示文本） |
| `attachments` | 冻结已就绪附件列表 | `attachments` | `attachments_json` |
| `replyTo` | 冻结引用预览与目标 ID | `replyTo?` / `replyToMessageId?` | `reply_json` |
| `createdAt` | 客户端发起时间戳（仅作本地序与 300ms 静默窗，不混排服务端时间） | `createdAt` + `enqueueSeq` | `created_at`（查询按 `created_at ASC, rowid ASC`） |
| `hasPosted` | 是否曾发起过 `POST`（决定重试时是否需先 `lookup`） | 内存态（重启恢复视为 `true`） | 内存态（重启恢复视为 `true`） |
| `state` / `failureKind` / `errorMessage` | `queued` \| `sending` \| `recovering` \| `failed_retryable` \| `failed_non_retryable` | `failureKind?` + `errorMessage?` | `failure_kind TEXT`（`v12` 新增）+ `last_error TEXT`（经 `updatePendingFailure` 写回） |

### 3. 核心时序：0ms 上屏、私聊离开屏障、超时先核对与回声去重

```mermaid
sequenceDiagram
  autonumber
  actor U as 用户
  participant C as 输入框 (主聊/话题)
  participant O as Outbox Store (按 scope 串行)
  participant B as 私聊卡片与离开屏障
  participant DB as 本地持久层 (IDB / SQLite v12)
  participant S as IM Server (HTTP + WS)

  U->>C: 发送消息 M1
  C->>O: enqueue(M1, key=K1)
  opt 一对一私聊
    O->>B: 同步登记发送屏障（锁定待刷盘草稿，延迟后续 leave/discard）
  end
  O-->>C: 0ms 清空输入框并保持聚焦可编辑
  O-->>U: 0ms 尾段渲染乐观气泡 M1（前 300ms 静默无转圈）
  U->>C: 0.3s 后继续发 M2（或立刻切往其他会话）
  C->>O: enqueue(M2, key=K2) 或触发 leave(cid)

  par 后台处理 M1（串行队头）
    O->>DB: 持久化 (K1, 冻结 payload)
    opt 一对一私聊
      O->>B: awaitPendingDiscard + 刷盘卡片草稿（超时 8s）
    end
    O->>S: 单次 POST /messages (Idempotency-Key: K1, 超时 15s)
    alt 情况 A：WS 回声早于 HTTP 到达
      S-->>O: WS message.created (id=msg1, client_idempotency_key=K1)
      O-->>U: 按 K1 原位无缝收敛 M1 为 msg1（零闪烁、无重复）
      S-->>O: HTTP 201 (id=msg1) → 幂等忽略并删 DB 记录
    else 情况 B：超时 / 网络中断 / 5xx
      O->>S: 单次 GET /message-attempts/K1（超时 8s）
      alt 已落库
        S-->>O: 200 msg1
        O-->>U: 原地收敛 M1 为 msg1，删 DB 记录
      else 404 或核对失败
        O->>DB: updateFailure(K1, retryable, reason)
        O-->>U: M1 转失败气泡（重试 / 删除），移出队头
      end
    end
    opt 私聊屏障释放
      O->>B: 释放 M1 屏障（若已离开会话且无后续私聊在途，再执行 discardOnLeave）
    end
  end

  Note over O: M1 结束（收敛或失败）立即推进队头处理 M2
  O->>S: 单次 POST /messages (Idempotency-Key: K2, 超时 15s)
```

### 4. 状态转换与错误分流矩阵（按真实后端 `(status, code, detail)`）

| 后端响应 / 异常 | 分类 | 气泡与会话动作 | 队列与恢复规则 |
|---|---|---|---|
| 网络断开、请求超时（15s）、`5xx`、`408`、`429` | 可重试（先单次核对 8s） | 核对命中直接收敛；未命中/核对失败转 `failed_retryable`，显示原因 +「重试 / 删除」 | 移出活跃队列并推进下一条；切走会话时会话行/PA 置顶行标红 `!` |
| 私聊卡片草稿保存失败（含 8s 超时 / 冲突读取失败）或 `422 interaction_background_too_large` | 可重试 | 保留卡片编辑且不消费背景，气泡转 `failed_retryable` 显示既有恢复说明 +「重试 / 删除」 | 移出活跃队列；点击「重试」时先核对（若曾 POST），确认未落库则重新刷盘卡片（8s）+ POST（15s） |
| `404`（`reply target not found` / `resource not found`）或 `400` / 其他 `422`（非背景过大且非话题根不可用） | 不可重试业务错误 | 若 404 语义模糊先核实会话仍可写（不误触发失权关闭）；气泡转 `failed_non_retryable` 显示具体原因 +「重新编辑 / 删除」 | 移出活跃队列；「重新编辑」恢复可见文字、`draftMentions` 及有效附件（遇到 `reply target not found` 清掉失效引用，遇到 `resource not found` 剔除失效附件），不复用旧 `Idempotency-Key` |
| `404 thread root not found` 或 `422 thread root is not available` | 话题根不可用 | 清理该 `threadRootId` 下本地未发记录，按既有话题不可用提示处理，**不收起父会话** | 取消该话题队列在途请求 |
| `409 message_attempt_conflict` | 幂等键冲突 | 先单次只读核对 `GET /message-attempts/:key`（8s）排除丢包竞争；若仍冲突则转 `failed_non_retryable` 提供「重新编辑 / 删除」 | 重新编辑后以全新 `Idempotency-Key` 发起新发送 |
| `409 conversation_dissolved`、`403 agent_private`、`403 agent_project_restricted` | 会话只读/解散终止 | 清理该会话全部本地未发记录与持久行，刷新会话详情展示既有已解散/私有助手/项目级只读横幅，**保留历史可读** | 取消该会话全部在途队列 |
| `404 conversation_id not found` 或其他 `403`（非上述只读码） | 失权撤权终止 | 立即清理该会话全部本地未发记录，按既有撤权契约收起不可访问会话并从列表移除 | 取消该会话全部在途队列 |
| `401` 刷新最终失败 / 退登 / 换号 / 切服务 | 身份终止 | 立即中止在途请求并清空原账号/原服务内存与持久未发记录 | 迟到响应按 `ownerSession` / `sendEpoch` 丢弃 |
| 页面刷新 / Desktop 重载 / iOS 冷启动 | 启动恢复 | 恢复到对应会话/话题消息流独立尾段，自动执行一次只读核对（8s）；命中收敛，未命中/离线转 `failed_retryable` | **严禁自动 POST**；iOS 首次 sync 确认访问前遵守既有权限门禁，不伪造已撤销会话 |

### 5. Web / Desktop 与原生 iOS 关键细节与跨端交互约定

- **Web / Desktop（`auth-fetch.ts`、`chat-api.ts`、`interaction-background.ts`、`optimistic-send-store.ts`、`message-pane.tsx`、`thread-column.tsx`、`conversation-sidebar.tsx`、`personal-agent-entry.tsx`）**：
  - **超时与错误结构化**：`authFetch` 在 `offline_cached` 启动刷新（L74）与 `401` 刷新（L86）两处均将 `forceRefreshSession()` 与 `init?.signal` 竞态绑定，超时立即抛 `AbortError`；`createMessage` 移除内置二次 `send()`，支持 `signal` / 15s 超时并抛出含 `{ status, code, detail }` 的结构化错误；`lookupMessageAttempt`、`saveInteractionDraft`、`readInteractionDraft` 均接入 8s 超时 `signal`。
  - **退登与撤权清理**：`optimistic-send-store.ts` 注册进既有 `forgetComposerUser` / `forgetComposerConversation`（`composer-draft-store.ts`）与 `useAuthStore` 账号变更订阅，统一负责取消在途 `AbortController`、清内存队列与清 IndexedDB。
  - **无闪烁渲染与非阻塞输入**：`MessagePane` 与 `ThreadColumn` 解除发送锁框（`composerBusy` 仅表达只读/解散）；在正式时间线末尾拼接独立未收敛尾段，并为已收敛消息维护会话内 `visualKey` 映射（`message.id → client_idempotency_key`）复用同一 React 节点；未确认气泡屏蔽引用回复/开话题/分支等依赖真实 `message.id` 的动作。
  - **列表失败标识**：`conversation-sidebar.tsx` 的 `ChatRowSummary` 与 `personal-agent-entry.tsx` 的置顶 PA 卡片均订阅 `useFailedSendConversationIds(selfUserId)`，当对应会话（含其任意话题）存在失败气泡时显示轻量红叹号标识。
- **原生 iOS（`Transport.swift`、`Session.swift`、`ChatAPI.swift`、`ChatRepository.swift`、`ChatStore.swift`、`ConversationView.swift`、`ThreadView.swift`、`ChatListView.swift`）**：
  - **按请求超时与统一话题发送**：`Session.request(...)` 新增可选 `timeout: TimeInterval?` 覆写 `URLRequest.timeoutInterval`（发送 15s、核对 8s、卡片刷盘 8s，默认仍为 30s）；`sendThread` 改走冻结请求体 + `Idempotency-Key` 路径并与主聊共享 `PendingSend` / `SendAttempt` 模型。
  - **SQLite `v12` 与草稿解耦**：在 `ChatRepository.swift` 注册 `v12_pending_sends_outbox`（将 `schema.version` 从 `'11'` 更新为 `'12'`），幂等新增 `thread_root_message_id TEXT` 与 `failure_kind TEXT` 列；补充 `updatePendingFailure` 更新已存在行的 `failure_kind` / `last_error` / `updated_at`；`pendingAttempts()` 改为 `ORDER BY created_at ASC, rowid ASC`；彻底解除 `upsertPending`/`removePending`/`ConversationView.draft` 与 `drafts` 表的旧双向覆盖逻辑。
  - **事件原位收敛与话题离线可写一致**：`ChatStore.consume` 收到 `sender_user_id == user.id` 的 `message.created`（携带 `client_idempotency_key`）时，直接解析 `ChatMessage` 原地收敛主聊 `timelines` 或通过针对性话题收敛通道原地写入 `ThreadReplyWindow`（不触发 `threadRevision += 1` 整页重载）。`ThreadView.writable` 去掉对已打开话题的 `!offline` 强限制（只要会话可写、未失权且已加载当前话题根 `window.root != nil`，断网时保持输入框可用，发出后平滑转失败气泡，与 Web `ThreadColumn` 及 iOS 主聊行为一致）。
  - **列表与 PA 置顶行失败标识**：`ChatListView.swift` 的普通会话行与独立置顶 `personalRow` 均读取 `store.hasFailedSends(chat.id)`（覆盖主聊与该会话下任意话题）渲染轻量红色 `exclamationmark.circle.fill` 标识。
- **跨端共享交互与布局约定（Web / Desktop / iOS 一致）**：
  - **右对齐气泡侧状态与失败布局**：在右对齐本人气泡左侧预留固定紧凑状态槽（约 18–20px，避免正文宽度跳动）：发送前 300ms 静默空白；超过 300ms 仍在途显示低对比度加载指示；失败时显示红叹号图标，并在气泡正下方紧跟右对齐、可自然换行的紧凑次级行——展示本地化简短原因 + 低权重操作按钮（「重试」「删除」或「重新编辑」「删除」），绝不把失败文案挤进气泡同行压缩正文宽度。
  - **删除动作零摩擦**：点击失败气泡「删除」直接移除该条失败气泡并删除本地持久记录，不弹二次确认弹窗（删除前气泡正文保持可选择复制）。
  - **「重新编辑」草稿回填与冲突确认**：
    - 回填内容：恢复可读正文（Web 同步恢复 `draft` 与 `draftMentions`，绝不暴露 `<mention/>` XML；iOS 恢复可读 `content`）及仍有效的已就绪附件（若失败原因为 `reply target not found` 则清除失效引用；若为 `resource not found` 则跳过失效附件并说明）。
    - 草稿冲突判断：当目标输入框存在非空文本、已就绪待发附件或上传中/失败附件时（对齐既有 `ComposeMessage` 冲突判定），不静默覆盖，Web 复用既有轻量确认弹窗、iOS 使用原生 `.confirmationDialog` 提供「替换当前草稿 / 取消」；草稿为空时直接回填、聚焦输入框并移除该失败气泡。
  - **列表失败标识固定槽位**：红叹号置于会话行与置顶 PA 行预览文字前缘（与既有时间戳、未读徽章分离，不挤压未读数与时间排版），附完整中英文可访问标签。

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 组 1：代码、契约与跨端一致性审查（M1 + M2） | 改动是否正确兑现 0ms 乐观上屏、独立尾段排序、串行队列跳过失败项、单次 15s POST + 8s 核对防重、`authFetch` 两处刷新超时、`client_idempotency_key` 零 N+1 且仅发送者可见、私聊离开屏障、后端 `(status, code, detail)` 精确分流、iOS `v12` 迁移及账号/撤权隔离，delta-spec 是否准确 | `change-code-review`（M1、M2 实施后及交付前校对） | 核对 `packages/product-contracts`、`apps/im-server`、`src/IM/frontend`、`src/IM/ios` diff 与单测/集成测试证据，运行 `./scripts/docs-check`、`check_platform_parity.py` 与 `pnpm run check:client-contracts` |
| 组 2：真实产品体验与交互走查（M1 Web/Desktop + M2 iOS） | 真实主聊、话题与置顶 PA 入口中发消息是否 0ms 上屏不锁框、300ms 内无加载圈闪烁、弱网/断网超时先核对再转失败气泡且不阻塞后续连发、失败态窄屏排布与「重试 / 重新编辑 / 删除」及列表/PA 红叹号与刷新/冷启动恢复是否自然清晰 | `frontend-experience-review` + `product-journey-review`（M1 用隔离 Web E2E 栈；M2 用 iOS 模拟器与 Swift 测试验证） | 隔离 `./scripts/e2e-up.sh` 启动真实 IM + Web 走查全流程（含 Playwright `page.route` 模拟延迟/超时/回包丢失/504/409/404 与离线）；iOS 运行 `NanoIMTests` 及模拟器主聊/话题验证 |

## 契约层增量 (delta-spec)

- **IM 会话与消息**（[conversations-messages.md](specs/im/conversations-messages.md)）：更新 `docs/specs/im/conversations-messages.md` 中普通发送幂等恢复（明确跨端适用与发送者专用 `client_idempotency_key` 回显）、草稿附件失败反馈与私聊交互背景超限条款。
- **Web 聊天体验**（[web-chat-ux.md](specs/im/web-chat-ux.md)）：在 `docs/specs/im/web-chat-ux.md` 新增主聊天与话题 0ms 乐观发送与失败恢复 Requirement，并更新草稿隔离与私聊交互背景（含卡片保存失败、多端草稿冲突自动同步与背景过大）条款。
- **原生 iOS 客户端**（[ios-client.md](specs/im/ios-client.md)）：在 `docs/specs/im/ios-client.md` 新增原生主聊天与话题 0ms 乐观发送与失败恢复 Requirement，并更新未确认发送恢复与私聊交互背景（含卡片保存失败、多端草稿冲突自动同步与背景过大）条款。
- **Desktop 客户端**：`no spec delta`（Desktop macOS / Windows 主窗口直接复用 `src/IM/frontend` 前端构建与既有 `desktop-client.md` 服务/账号隔离及重载保态契约，不新增独立宿主契约）。

## 风险与回退

- **风险 1：旧服务端尚未升级时不返回 `client_idempotency_key`**。缓解：客户端对缺省该字段的响应仍按 `POST` 返回的 `message.id` 完成收敛并清理乐观项，不会卡死或报错。
- **风险 2：本机时钟偏移或列表合并导致滚动锚点抖动/双气泡**。缓解：未确认/失败气泡固定作为独立尾段按本地入队序渲染，收敛时使用稳定视觉 Key；单测覆盖「时钟快慢 5 分钟」「WS 先于 HTTP」「HTTP 先于 WS」「历史 summary 刷新竞态」「连续两条相同正文」。
- **风险 3：iOS SQLite `v12` 迁移与旧版 `SendAttemptStore` 降级模式共存**。缓解：`v12_pending_sends_outbox` 幂等检查列存在性并保持新增列可空，迁移单测覆盖从真实 `v11` 库含存量 `pending_sends` 平滑升级并在消息流底部恢复。
- **回退方案**：`client_idempotency_key` 为纯可选附加字段，iOS SQLite `v12` 新列可空；若需回退可直接 revert 本 unit 提交，不影响服务端既有消息表与历史数据兼容性。

## 一次性部署迁移

无。服务端 `messages.caller_idempotency_key` 列已存在；Web IndexedDB 新增字段均为可选兼容字段；iOS 本地 GRDB `v12` 迁移在客户端打开本地库时自动执行。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 栈（IM Server + Web 前端） | `./scripts/e2e-down.sh` | `./scripts/e2e-up.sh` | `curl -fsS "http://127.0.0.1:${IM_PORT}/health"`（端口由 `.e2e-state.json` 输出） |

**Review 驱动方式**：
- 协议与逻辑验证：运行 `pnpm --filter @nano/product-contracts test`、`pnpm --filter @nano/im-server test`、`pnpm --filter @nano/im-frontend test`、`pnpm run check:client-contracts`、以及 iOS `xcodebuild test` / Swift 单元测试。
- 真实交互与视觉验证：使用 `./scripts/e2e-up.sh` 启动隔离 IM + Web 前端，在隔离栈中通过既有注册/测试引导建立测试账号与私聊/群聊/话题，使用真实浏览器（Playwright）验证主聊、话题与置顶 PA 的 0ms 乐观上屏、快速连发与刷新恢复，并通过 Playwright `page.route` 精确模拟慢网延迟（>300ms）、15s 发送超时、服务端已落库但回包中断（验证核对收敛不重复）、504/离线失败气泡、409 群解散与 404 引用删除场景；iOS 在本机 Simulator 验证主聊与话题同等交互。验收结束后运行 `./scripts/e2e-down.sh` 回收进程与临时状态。

**验收前置**：本机 Node/pnpm 环境（M1）与 Xcode / iOS Simulator（M2，可通过 `xcodebuild -version` 与 `xcrun simctl list devices` 检查；若无 Simulator 运行环境则在 review 中明确记录缺口并以单元测试覆盖逻辑路径）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 共享契约、IM 服务端回显与 Web / Desktop 乐观发送全链路 | 无 | 串行组 1 | `packages/product-contracts/src/**`、`apps/im-server/src/**`、`src/IM/frontend/src/**`、`src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js` | [reviewer] 在 Web（Desktop 共享前端）主聊天框、话题回复框与置顶 PA 入口验证：纯文本/`@提及`/引用/已就绪附件发送 0ms 上屏并立即清空输入框不锁框；连发多条按序上屏与落库；快网 300ms 内无加载圈闪烁、慢网 >300ms 气泡左侧出现克制加载态；弱网超时先核对防重，未落库转失败气泡（底部紧凑原因 +「重试 / 删除」）且不阻塞后续连发；私聊改完卡片立刻发并切走不丢背景，卡片保存失败与 422 背景过大不锁框且可气泡重试；不可重试 4xx 提供「重新编辑（恢复 `@提及` 与有效附件、防静默覆盖草稿）/ 删除」；409 群解散与 403 私聊只读保留历史只读并清理未发气泡，404 引用删除不误关会话，失权 403/404 立即收起；切走会话后台失败时普通列表行与置顶 PA 行均显示轻量红叹号；刷新后恢复到消息流底部先只读核对且不自动重发。[worker] `client_idempotency_key` 经 `historySummary`/`projectMessage`/`senderView` 零 N+1 仅对原发送者回显（排除外部镜像与内部键）且 WS 推送/回放对他人剥离；`pnpm run check:client-contracts` 零漂移；`createMessage` 移除隐式二次 POST 并保留结构化 `{ status, code, detail }`；`authFetch` 两处刷新路径（`offline_cached` 与 `401`）及卡片保存均受超时 `AbortSignal` 约束；`optimistic-send-store` 接入既有退登/撤权清理；Vitest 覆盖主聊/话题串行队列、时钟漂移尾段排序、WS/HTTP/summary 竞态、相同正文连发、私聊离开屏障、IndexedDB 多条恢复与旧单槽测试迁移全绿；隔离 E2E 浏览器走查留证并回收资源。 |
| M2 | 原生 iOS 主聊天与话题乐观发送全链路对齐 | M1 | 串行组 2 | `src/IM/ios/NanoIM/**`、`src/IM/ios/NanoIMTests/**` | [reviewer] 在原生 iOS 主聊天、话题回复框与置顶 PA 入口验证与 Web/Desktop 一致的全部体验：0ms 乐观上屏且永不锁输入框（含主聊纯文本/`@提及`/引用/已就绪附件与话题纯文本/`@提及`/引用，已打开话题断网不隐藏输入框）；连发多条按序上屏与落库；300ms 静默窗与超时先核对再判败；失败气泡左侧红叹号 + 下方紧凑原因与「重试 / 删除」（可重试与私聊卡片背景失败）或「重新编辑（防静默覆盖草稿）/ 删除」（可写 4xx）且不阻塞后续消息；409 群解散与 403 私聊只读保留历史只读并清未发记录，失权立即收起；切走会话后台失败时普通列表行与置顶 `personalRow` 均展示红叹号；冷启动恢复到对应会话/话题底部只读核对且不自动 POST，保持既有首次 sync 权限安全门禁与退登/切服/失权清理。[worker] `Transport`/`Session` 支持按请求 15s/8s 超时；`sendThread` 接入 `Idempotency-Key` 与持久化；`InteractionDraftCoordinator` 落地私聊发送-离开屏障与 8s 刷盘超时；`ChatRepository` 注册 `v12_pending_sends_outbox`（从 `v11` 升级、`schema.version = '12'`）、补充 `updatePendingFailure`、按 `created_at ASC, rowid ASC` 排序并解除与 `drafts` 表旧耦合；`ChatStore.consume` 原位收敛本人 `message.created` 到主聊与 `ThreadReplyWindow`（不触发 `threadRevision += 1` 整页重载）；iOS 构建与 `NanoIMTests`（含 `v11 → v12` 迁移单测）全绿并留存验证证据。 |
