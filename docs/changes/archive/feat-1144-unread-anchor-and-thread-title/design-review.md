# feat-1144: Design Review

## Round 1

基于 `origin/develop @ 2178374a0` 独立核对 [spec.md](spec.md)、[design.md](design.md)、4 份 delta-specs（`specs/im/{conversations-messages,web-chat-ux,desktop-client,ios-client}.md`）及仓库真实源码。整体方案选型（泛化 `ROLE.md` 签名链路做双轨隔离一次性调用、三层标题兜底、主会话与侧边话题统一首条未读顶部锚定与访问期锁定分隔线）方向清晰，与 `AGENTS.md` 架构红线一致；但在共享契约、DSH 运行时参数、服务端未读/回执语义、Agent 触发入口以及多端通知展示层上存在若干与真实代码基线不吻合的阻塞与重要缺口，需在 R2 补齐后方可进入实施。

### Findings

1. **`[Blocking]` `POST /conversations/:id/read` 携带 `receipt_message_ids: []` 的契约、服务端与双端渐进已读存在四处断层**
   - **证据**：
     - `packages/product-contracts/src/im-chat-http.ts:296` 中 `chatHttp.markConversationRead.body` 为 `z.object({last_read_message_id:string})`，未声明 `receipt_message_ids`；`design.md:223-243`（§接口与数据流）漏写了该字段扩展。Web 经 `chatRequest('markConversationRead', ...)`（`im-chat-http.ts:354-370`、`src/IM/frontend/src/features/chat/chat-api.ts:477-479`）传 `receipt_message_ids: []` 将直接触发 `pnpm typecheck` 报错。
     - `apps/im-server/src/messaging.ts:2158-2183` 在当前 `origin/develop` 上会无条件执行 `UPDATE message_receipts SET status=2 WHERE recipient_id=? AND status<2 AND message_id IN (SELECT id FROM messages WHERE conversation_id=? AND rowid<=? ...)`，并不识别 `receipt_message_ids: []`。若 `feat-1144` 早于 `#920` 合入或在当前基线独立验收，点击「回到底部」跳过中间未读仍会把全部未露面消息标为对外已读（`status=2`），直接违背 `specs/im/web-chat-ux.md:11`、`specs/im/ios-client.md:10` 及 M1/M3 退出标准。
     - `src/IM/frontend/src/features/chat/components/use-message-read-boundary.ts:31-37, 62-66` 当前在 `useEffect` 挂载时即触发 `reportReadBoundary()`，且第 33 行写死 `const id = directReadThroughId ?? findLastReadableMessageId(messages)`（私聊 `listMessages` 返回的 `direct_read_through_message_id` 为主时间线最新一条，`apps/im-server/src/messaging.ts:2450-2451`）。若未明确约束「仅当用户真正到达底部时才使用 `directReadThroughId`，渐进底边水位线不得被其覆写」，私聊单条超屏长回复进门仍会立即全清。
     - iOS 侧：`src/IM/ios/NanoIM/Features/Chat/ChatReadReceipts.swift:111-113` 硬编码 `body: ["last_read_message_id": messageID]`（未纳入 `design.md` 修改清单）；`src/IM/ios/NanoIM/Features/Chat/ConversationView.swift:856-864` 只要气泡与视口相交 `>= 44pt` 即调用 `markRead`，`src/IM/ios/NanoIM/Features/Chat/ThreadView.swift:158, 528, 580-586` 默认 `.defaultScrollAnchor(.bottom, for: .initialOffset)` + `followsTail = true` 并在 `.task` 直接 `markRead(tailID)`——两者都会导致单条超屏长回复进门秒清零。
   - **修复要求**：
     - 在 `packages/product-contracts/src/im-chat-http.ts` 为 `chatHttp.markConversationRead.body` 增加可选字段 `receipt_message_ids: z.array(string).max(100).optional()`；在 `apps/im-server/src/messaging.ts:2180-2182` 实现前向兼容逻辑（传入数组时仅更新白名单内消息回执，`[]` 时跳过 `UPDATE message_receipts`；未传时保留旧行为），使本单不依赖 `#920` 合入顺序即可满足回执解耦。
     - 明确 Web `use-message-read-boundary.ts` 对 `directReadThroughId` 的底边/贴底门控，并补齐 iOS `ChatReadReceipts.swift`、`ConversationView.swift`（改为底边进视口 + 首帧护盾）与 `ThreadView.swift`（初始 `followsTail` / `.defaultScrollAnchor` 与首条未读锚定解耦）的具体设计。

2. **`[Blocking]` `runtime.oneshot_text` 在 DSH 推理模型上存在 `maxTokens: 128` + 硬编码 `low` 必然截断/拒收风险，且 `tool_approval_model` 来源与 `RuntimePartitions` 只读白名单未对齐代码**
   - **证据**：
     - `design.md:127` 写明 DSH 分区调用 `ctx.llm.stream` 传「低推理强度 `low`、`maxTokens: 128`、超时 `25s`」。核对现有实现：`packages/dsh-integration/src/index.ts:1061-1068`（`configuration.signature`）使用 `maxTokens: 2048`，`packages/dsh-integration/src/policy/classifier.ts:35, 43, 51` 阶段 1 使用 `maxTokens = 2112` 并先调用 `await ctx.llm.resolveModelInfo(reviewer.provider, reviewer.model, ...)` 再按 `model.reasoning?.efforts` 选择可用档位。对推理/思考模型，reasoning tokens 计入 `maxTokens`，`128` 会在思考阶段直接耗尽导致 `assembly.finish.kind === 'length'` 且输出空正文；对固定推理或不支持 `low` 的模型（见 `apps/node/src/configuration.ts:384-390`），硬编码 `reasoningEffort: 'low'` 也会被 provider 拒绝。
     - `packages/dsh-integration/src/index.ts` 内不存在独立的 `tool_approval_model` 全局服务；该配置由 `apps/node/src/configuration.ts:394-398` 注入到每个 DSH `AgentConfiguration.approval.reviewer`（`{ provider, model }`），热更新走 `packages/dsh-integration/src/agent-config.ts:443-452`。设计未指明从 `config.approval?.reviewer` 读取，也未写明 `reviewer` 调用失败/不可用时自动回退至 `config.provider / config.model`。
     - `apps/node/src/runtime-partitions.ts:582` 仅把 `method.startsWith('configuration.')` 和显式数组视为 `readOnly = true`。`configuration.signature` 借前缀免于 `this.execution(...)` 写路径包装，而新方法名 `'runtime.oneshot_text'` 若不加入该只读白名单，会被当作写操作进入 `store.lifecycle.run`。
     - `packages/cli-runtime/src/drivers/signature.ts:195` 当前硬编码 `acknowledged(turn, 'signature', 50_000)`，抽出通用 one-shot 执行器时需显式参数化 `timeoutMs` 以对齐设计声明的 `45s`。
   - **修复要求**：在 `design.md` 中将 DSH `runtime.oneshot_text` 明确为：先 `resolveModelInfo` 选择模型支持的最低推理档位（无 `reasoning` 则省略），为推理模型预留足够 `maxTokens`（例如至少 `1024`–`2048`，由 prompt 与输出净化限制最终短标题长度，而非用 `maxTokens: 128` 截断思考链）；明确优先取 `config.approval?.reviewer` 并在失败时回退 `config.provider/model`；将 `'runtime.oneshot_text'` 列入 `apps/node/src/runtime-partitions.ts:582` `readOnly` 白名单。

3. **`[Blocking]` 共享契约注册表多处漏项/文件指错（会直接触发编译与 `inventory:contracts` 失败），且 Agent 回复触发钩子遗漏 PA 复核投递与 `NO_REPLY` 哨兵**
   - **证据**：
     - **`apps/im-server/src/node-rpc-policy.ts:54-94` 遗漏**：`NODE_RPC_POLICIES` 带 `satisfies {[K in NodeCommand]: NodeRpcCommandPolicy<K>}` 穷举约束，新增 `'node.thread.title.request'` 必须在此登记策略；且因外部 CLI 超时为 `45s`，其 `budget` 必须如 `'node.agent.signature.request'`（第 76 行）配置为 `timed(60_000)`，不能走默认 `10s`。
     - **`packages/product-contracts/src/im-http-routes.ts` 遗漏**：新增 `PATCH /im/v1/conversations/:conversation_id/threads/:root_id/title` 必须在 `imHttpRoutes` 登记 `PATCH: 'json'`，否则 `im-chat-http.ts`、`scripts/contract-inventory/im-domains.ts` 与 `scripts/generate-client-contracts.ts:107` 均无法通过。
     - **`packages/product-contracts/src/im-user-events.ts:13-43, 71` 指错文件**：`design.md:15` 写为在 `src/im-chat-frames.ts` 新增 `thread.title_updated`，但用户流事件声明与白名单 `stateEvents` / `userEventNames` 实际位于 `packages/product-contracts/src/im-user-events.ts`；未登记会直接触发 `scripts/contract-inventory/relay-wire.ts:56` `undeclared IM user event` 失败。另需同步扩展 `packages/product-contracts/src/chat.ts:358-382` 的 `UnreadThreadSummary` 与 `ChatMessage['thread']` 类型以匹配 `im-chat-http.ts:251-253` 的 `satisfies`。
     - **Agent 话题回复触发入口遗漏**：除 `apps/im-server/src/chat-streaming.ts:94-110`、`apps/im-server/src/messaging.ts:1040-1133`（`publishAgent`）与 `1147-1228`（`send`）外，`apps/im-server/src/personal-actions.ts:431-447, 538, 634` 在 PA 以 `representation !== 'owner'`（`type === 'agent'`）向其他会话话题投递复核回复时，直接调用 `messaging.insertMessage(..., 'agent', ..., 'completed', { publish: false, thread_root_id })` 并经 `publishMessages([m])` 广播。此外，`apps/im-server/src/messaging.ts:1348-1355`（`requireAgentContent`）明确将 `m.content.trim() === 'NO_REPLY'` 与无文本/附件/卡片/`task_cards` 的消息视为非实质回复，而 `design.md:131` 未排除 `NO_REPLY` 及纯 `tool_calls` 空终态，易在首个空壳/静默轮浪费唯一一次标题抢占机会。
   - **修复要求**：在 `design.md` 补齐 `node-rpc-policy.ts`、`im-http-routes.ts`、`im-user-events.ts`、`chat.ts` 变更点；将 `ThreadTitleJobs` 触发收口到 post-commit 统一入口（覆盖流式完成、`publishAgent`、`send` 与 `personal-actions.ts` 的 `publishMessages`）并显式对齐 `requireAgentContent`（排除 `NO_REPLY` 与无正文/附件/交互卡片/`task_cards` 的空终态）。

4. **`[Important]` 主时间线 `first_unread_message_id` 计算在 `last_read_message_id IS NULL`、`listUnread` 混含话题未读与二次刷新重锚上存在口径漂移**
   - **证据**：
     - `apps/im-server/src/threads.ts:119-150` 中 `listUnread()` 返回的是 `main + topics`（主时间线未读 + 全部话题未读之和）。`design.md:146` 写“若按 `listUnread` 口径主时间线未读数为 `0`”，若直接复用 `listUnread()`，当主时间线无未读但存在未读话题时会被误判为非 0。
     - `apps/im-server/src/messaging.ts:680, 2108` 创建成员记录时 `last_read_message_id = NULL, unread_count = 0`。当用户新加入一个已有 50 条历史消息的群，之后收到 1 条新消息（`unread_count = 1, last_read_message_id = NULL`），若按 `design.md:145` 将 `mainWatermark` 设为 `0`，则 `rowid > 0 ORDER BY rowid ASC LIMIT 1` 会把 `first_unread_message_id` 错指到几周前的第 1 条历史消息而非刚到达的第 51 条。
     - `GET /messages` 与 `GET /threads/:root_id` 在 Web/iOS 实时事件刷新时会被反复不带 `before` 重拉（`src/IM/frontend/src/features/chat/use-chat-stream.ts:212-213, 238`、`src/IM/frontend/src/features/chat/components/thread-column.tsx:355-356`、`src/IM/ios/NanoIM/Features/Chat/ChatEventProcessor.swift:357`、`ThreadView.swift:453-455`），其中 `ThreadColumn` 还会带 `from_cursor` 而不带 `before`。
   - **修复要求**：
     - 服务端拆出纯主时间线未读判定，先以存储的 `main_unread_count > 0`（`unreadThreadBreakdown`）门控；当 `last_read_message_id` 非空时取 `rowid > mainWatermark` 最早一条合格主消息（含外部影子会话对端入站条件）；当 `last_read_message_id IS NULL` 且 `main_unread_count > 0` 时，按合格主消息倒序取第 `main_unread_count` 条（`ORDER BY rowid DESC LIMIT 1 OFFSET (main_unread_count - 1)`），同时兼容全新会话全未读与新入群成员历史消息场景。
     - `GET /threads/:root_id` 仅在 `!q.before && !q.from_cursor` 返回首屏锚定元数据；各端明确仅在单次会话/话题访问首次锚定前消费 `first_unread_message_id`，后续实时刷新或跨端 `conversation.read` 绝不二次抢滚。

5. **`[Important]` 三端通知复用遗漏实际渲染层文件，且 Desktop/Web 同会话多话题抑制与浏览器通知 `tag` 覆盖存在体验死角**
   - **证据**：
     - **iOS 展示层遗漏**：`src/IM/ios/NanoIM/App/NanoIMApp.swift:899-917` 在会话已存在于列表时忽略 `banner.fallbackTitle`，固定展示 `conversation.title` + `banner.summaryLabel`（`src/IM/ios/NanoIM/Features/Chat/ChatText.swift:31-40`）。仅改 `ChatEventProcessor.swift` 无法在屏幕上呈现 `thread_title`，必须同步修改 `ChatText.swift`（扩展 `ChatBanner`）与 `NanoIMApp.swift:899-917`。
     - **Web 展示层与通知 `tag` 遗漏**：`src/IM/frontend/src/features/notifications/agent-completion-accumulator.ts:18-24` 的 `AgentCompletionCandidate` 需新增 `threadTitle` / `threadRootId`；`src/IM/frontend/src/app/App.tsx:37-48` 与 `src/IM/frontend/src/features/chat/components/in-app-toast.tsx:30-58` 在私聊下不展示 `senderName` 且首行直接渲染 `conversationTitle`，需明确 `ToastPayload` 如何向 `InAppToast` 呈现 `"{sender} · {thread_title}"`。同时 `src/IM/frontend/src/features/notifications/agent-completion-notifier.tsx:52` 按 `im-conv-${candidate.conversationId}` 设置浏览器 `Notification.tag`，同会话多个并行话题先后回复会互相覆盖，话题通知需将 `threadRootId` 纳入 `tag`。
     - **同会话多话题抑制冲突**：`apps/desktop/src/notifications/classification.rs:58-63, 245-257`（`is_viewing_conversation_route` 仅比对 `/chat/{cid}` 前缀，忽略 `?thread=`）与 `src/IM/frontend/src/features/chat/hooks/use-global-message-toast.ts:206-208`（`isViewingConversation` 仅比对 `pathname`）会在用户停留在主聊天或话题 A 时吞掉同会话话题 B 的提醒（对比 iOS `ChatEventProcessor.swift:269` 已按 `targetRoot == nil || targetRoot == openThreadRoot` 精准判断），直接与 `specs/im/desktop-client.md:9`（「未聚焦当前话题路由」）及 `spec.md` 场景 1 矛盾。
   - **修复要求**：在 `design.md` 与 M3/M4 补齐上述展示层文件清单、Web 话题通知独立 `tag`、以及 Desktop `classification.rs` 与 Web `use-global-message-toast.ts` 的 `?thread=` 精细聚焦抑制规则。

6. **`[Minor]` `scripts/check_source_size.py` 800 行硬门禁涉及的临近上限文件需提前规划拆分**
   - **证据**：按 `scripts/check_source_size.py:199-219`，当前 `<= 800` 行的非存量文件一旦超限即直接阻断 CI。除 `design.md:39` 已关注的 `message-pane.tsx`（740 行）与存量 `thread-column.tsx`（1364 行）外，以下拟改文件余量极窄：
     - `src/IM/ios/NanoIM/Features/Chat/ChatModels.swift`：**773 行**（仅余 27 行）
     - `src/IM/frontend/src/features/chat/components/use-message-scroll.ts`：**681 行**（仅余 119 行，而设计计划放入首次未读锚定、3 页回拉、首帧护盾与锁定分隔线）
     - `src/IM/frontend/src/features/chat/hooks/use-global-message-toast.ts`：**704 行**（仅余 96 行）
   - **修复要求**：在 `design.md` 明确将 Web 首次未读锚定与有界回拉抽为独立模块（如 `use-unread-anchor.ts`），并将 iOS 新增话题标题与锚定辅助模型放入独立 Swift 文件，避免实施期超限返工。

### Verdict

**Changes Requested**

## Round 2

逐项复核 R2 修订后的 [design.md](design.md) 及 4 份 delta-specs（`specs/im/{conversations-messages,web-chat-ux,desktop-client,ios-client}.md`），并对照 `origin/develop @ 2178374a0` 真实代码基线核验 Round 1 全部 6 条 Findings 的关闭状态与新引入一致性。

### Round 1 Findings 关闭核验

| ID | 级别 | 核验状态 | 依据与确认要点 |
|---|---|---|---|
| F1 | `[Blocking]` | **已关闭** | `design.md:22,34,71-73,191-198,267-268,351-354` 及 `conversations-messages.md:5,12`、`web-chat-ux.md:11` 已完整补齐：`im-chat-http.ts` 为 `markConversationRead.body` 声明可选 `receipt_message_ids`；`apps/im-server/src/messaging.ts` 自包含实现前向兼容回执门控（不依赖 `#920` 合入顺序）；Web `use-message-read-boundary.ts` 仅贴底态使用 `directReadThroughId`；iOS 补齐 `ChatReadReceipts.swift`、`ConversationView.swift` 底边进视口判定及 `ThreadView.swift` 首条未读与 `.defaultScrollAnchor(.bottom)` / 初始 `followsTail` 解耦。 |
| F2 | `[Blocking]` | **已关闭** | `design.md:40-42,143-149,294-297,352` 已修正：DSH `runtime.oneshot_text` 明确先 `ctx.llm.resolveModelInfo` 选择模型支持的最低推理档位并预留 `maxTokens: 2048`（避免推理模型思考链截断），明确从 `config.approval?.reviewer` 读取审批模型并在失败时回退 `config.provider/model`；`'runtime.oneshot_text'` 已纳入 `apps/node/src/runtime-partitions.ts:582` `readOnly` 白名单；`cli-runtime/src/drivers/signature.ts` 已参数化 `timeoutMs`（默认 `50_000`，标题场景传 `45_000`）。 |
| F3 | `[Blocking]` | **已关闭** | `design.md:21-26,31,37,152-158,280-291,351` 及 `conversations-messages.md:16,20` 已完整补齐 `node-rpc-policy.ts`（`timed(60_000)`）、`im-http-routes.ts`（`PATCH .../title`）、`im-user-events.ts`（`thread.title_updated` 登记至 `stateEvents` / `userEventNames`）与 `chat.ts`；Agent 话题回复触发收口覆盖全部 4 条路径（含 `personal-actions.ts` PA 复核投递）并显式对齐 `requireAgentContent` 排除 `NO_REPLY` 及纯 `tool_calls` 空终态。 |
| F4 | `[Important]` | **已关闭** | `design.md:35,171-181,269-279,339` 及 `conversations-messages.md:5,8-11`、`web-chat-ux.md:9-10` 已修正：拆出纯主时间线 `main_unread_count > 0` 门控（不混用含话题总和的 `listUnread()`）；`last_read_message_id IS NULL && main_unread_count > 0` 采用合格主消息倒序 `OFFSET (main_unread_count - 1)`；`GET /threads/:root_id` 限定 `!q.before && !q.from_cursor`；各端明确按 `(conversationId, rootId, visitKey)` 单次消费防后续刷新二次抢滚。 |
| F5 | `[Important]` | **已关闭** | `design.md:46-50,229-239,303-306,353-354` 及 `web-chat-ux.md:5,25`、`desktop-client.md:3-11` 已补齐三端实际渲染文件（iOS `ChatText.swift` + `NanoIMApp.swift`；Web `agent-completion-accumulator.ts`、`App.tsx`、`in-app-toast.tsx`、`notification-title-format.ts`），Web 浏览器话题通知采用独立 `tag: im-thread-${conversationId}-${threadRootId}`，Desktop `classification.rs` 与 Web `use-global-message-toast.ts` 均补齐按 `?thread=` 精细聚焦抑制。 |
| F6 | `[Minor]` | **已关闭** | `design.md:44-50,54,303,306,331,353-354` 已为临近 800 行门禁的文件预先规划独立新模块（Web `use-unread-anchor.ts`、`use-thread-scroll.ts`、`thread-header-title.tsx`、`notification-title-format.ts`；iOS `ChatThreadMetadata.swift`），拆分边界清晰。 |

### Findings

无新增 `[Blocking]` 或 `[Important]` 问题。R2 修订后的 `design.md`、4 份 delta-specs、五端对齐矩阵及 M1–M5 里程碑之间契约一致，与 `origin/develop @ 2178374a0` 代码基线及 `AGENTS.md` 架构红线吻合，可进入实施阶段。

### Verdict

**Approved**

## Round 3

响应用户 J 于 2026-12-24 的范围拆分与视觉/滚动边界确认，对收口后的 [spec.md](spec.md)、[design.md](design.md)、3 份 delta-specs（`specs/im/{conversations-messages,web-chat-ux,ios-client}.md`）及非规范参考文件 [deferred-thread-title-notes.md](deferred-thread-title-notes.md) 执行独立复审，并对照仓库源码与当前变更目录状态逐项核验。

### 复审核验清单

| 核验维度 | 结果 | 依据与核对详情 |
|---|---|---|
| 范围拆分与无残留 | **通过** | `specs/im/desktop-client.md` 已移除；全文检索 `spec.md`、`design.md` 及 3 份 delta-specs，零残留 `thread_titles`、`node-rpc` / `node-rpc-policy`、`runtime.oneshot_text`、`cliSignature`、`tool_approval_model`、`thread.title_updated`、`PATCH .../title`、`im-http-routes.ts`、`im-user-events.ts`、Desktop Rust `classification.rs`、`notification-projector` 或 `ChatThreadMetadata.swift` 等延后范围契约与里程碑；延后内容已以非规范声明完整归档于 `deferred-thread-title-notes.md`（未另开第二单）；零数据库 schema 迁移，不触及 Node/DSH/CLI/PA/Desktop Rust/内置 Skills。 |
| 约束 1：单次定位防回跳与旧跳动区隔 | **通过** | `spec.md`（Q3、范围与非目标、场景 1、验收标准）、`design.md`（Changelog R3、相关历史与相邻基线、关键决策 §2、风险 1/3、Runbook、M2/M3）与 3 份 delta-specs 完全对齐：按 `(conversationId, rootId ?? null, visitKey)` 隔离的不可逆单向状态机保证仅在进入时定位一次，阅读中途任何数据重拉、实时刷新、新消息或跨端已读均不二次跳回第一条未读，上翻历史不被新消息拉走，离线/缓存首绘期间用户主动滚动立即熔断；同时明确区隔已合入 `v2.13.0` 的 `#868`/`#923`，不将归因未明的无操作跳动宣称为已修复。 |
| 约束 2：首条未读不高亮与克制分隔线 | **通过** | `spec.md`（Q4、验收标准）、`design.md`（关键决策 §2）、`web-chat-ux.md`、`ios-client.md` 完全对齐：首条未读消息气泡与普通气泡一致，不加高亮/描边/外框（保留引用/搜索/深链显式定位的 `.im-work-message-target` 高亮）；「以下为新消息」弱化为可读小号灰字配两侧浅细线，去掉紫色胶囊底色/边框与分界处未读数字（新消息计数仅保留于右下角回到底部胶囊），并在本次访问期内稳定锁定不闪烁消失。 |
| Round 1/2 Findings（F1 / F4 / F6）与 `#920`/`#925` 协同 | **通过** | **F1** 完好（`im-chat-http.ts` `markConversationRead.body` 可选 `receipt_message_ids`、`messaging.ts:2180-2182` 前向兼容不依赖 `#920` 合入顺序、Web `use-message-read-boundary.ts` 贴底门控 `directReadThroughId`、iOS `ChatReadReceipts.swift`/`ConversationView.swift`/`ThreadView.swift` 底边进视口与首帧护盾）；**F4** 完好（纯主时间线 `main_unread_count > 0` 门控、`last_read_message_id IS NULL` 合格主消息倒序 `OFFSET (main_unread_count - 1)`、话题限定 `!q.before && !q.from_cursor`、单次消费）；**F6** 完好（核实文件行数与文档一致：`use-message-scroll.ts` 681 行、`message-pane.tsx` 740 行、`thread-column.tsx` 1364 行、`ChatModels.swift` 773 行，独立拆出 `use-unread-anchor.ts`、`use-thread-scroll.ts`、`ChatUnreadAnchor.swift` 守住 800 行门禁）；**F2 / F3 / F5** 随延后标题范围移出本单；**`#925`** 协同边界完好（`isPinnedToBottom() === (mode === "following")`，未读锚定未贴底时返回 `false`）。 |
| 五端对齐矩阵与 M1–M4 里程碑 | **通过** | 五端矩阵准确收敛为 Web `native-sync`、Desktop (macOS/Windows) `shared`、iOS `native-sync`、Node `platform-exempt`；M1–M4 依赖（G1→G2 并行→G3）、范围、退出标准及 `docs/specs/im/spec.md` 仅更新 3 份 area 计数（不触及 `desktop-client.md`）与设计正文完全一致。 |

### Findings

无新增 `[Blocking]` 或 `[Important]` 问题。记录 2 条非阻塞备注供实施阶段留意（不阻断进入实施）：

1. **`[Minor]` `design.md` 架构总览 Mermaid 状态名与正文略有出入**：`design.md:76` 流程图写为 `pending -> anchored | skipped -> done`，正文 §2（`design.md:113, 189`）定义为 `idle -> paging -> anchored | skipped`（`anchored` 与 `skipped` 即终态）。实施以正文 §2 四态模型为准。
2. **`[Note]` iOS 实施触点补充确认**：核对真实源码，除 `ThreadView.swift:528` 外，`ConversationView.swift:566` 亦带有 `.defaultScrollAnchor(location == nil ? .bottom : .top, for: .initialOffset)`，存在待锚定未读时需一并避免首帧强落底；另 `ThreadView.swift:550-563` 现有一枚纯图标圆形 `arrow.down` 按钮，M3 实施时直接升级为与 `ConversationView.swift` 一致的可中断「回到底部 / N 条新消息」胶囊并接入 `receipt_message_ids: []` 落底收敛。

### Verdict

**Approved**
