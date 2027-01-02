# feat-1268: 打开侧边话题未读收敛与统一阅读书签分隔线 — Design Review

## Round 1

### Metadata

- **reviewer**: `change-design-reviewer` (independent Gate 2 subagent)
- **target**: `docs/changes/feat-1268-open-thread-unread-and-reading-bookmark/{spec.md, design.md, specs/im/web-chat-ux.md, specs/im/ios-client.md, milestones/M1/.gitkeep}`
- **review_mode**: `full`
- **mode_reason**: Round 1 首次 Gate 2 独立设计审查，完整核验需求覆盖、现状源码断言、6 项关键决策、五端对齐矩阵、delta-spec、审查与录屏计划及 Milestone。
- **started_at**: `2026-12-31T13:47:37+09:00`
- **completed_at**: `2026-12-31T13:53:30+09:00`
- **duration**: `5m 53s`

### Verdict

**Issues Found** (`Changes Requested`) — **3 CRITICAL / 3 WARNING**（另有 4 条可选 Recommendations）

### Coverage 与证据

1. **需求与用户约束核对（`spec.md`）**：
   - 已逐条对照原始需求与 Q1–Q4 澄清记录：Q1（开侧栏期间左主聊仅更新回复数与预览摘要，关后滚主聊不再引导）、Q2（方案 A：上翻看旧消息收到新回复且未滑到底即关侧栏或切话题时保留真实未读交回主聊）、Q3（主会话与侧边话题跨端统一 Slack/飞书/Discord 风格「阅读书签」分隔线）、Q4（分屏失焦停在底部时直接点 `×` / `Escape` 顺手补清底部可见已读，平时失焦仍不自动清）。
   - `spec.md` 的 2 组 `Requirement` / 7 条 `Scenario` 均以用户可观察语言撰写，未向验收标准泄漏内部实现细节；范围与非目标明确排除了群设置盖住话题清未读与图片遮挡已读回执，无越界改动后端 schema 或协议。
2. **现状源码与 6 项关键决策核实**：
   - 已逐一核对 Web/Desktop 实际产品组装入口源码（`src/IM/frontend/src/features/chat/` 下 `use-thread-scroll.ts`、`use-message-scroll.ts`、`use-unread-anchor.ts`、`use-message-read-boundary.ts`、`thread-column.tsx`、`message-pane.tsx`、`message-bubble.tsx`、`thread-unread-jump-pill.tsx`、`chat-workspace-page.tsx`、`use-chat-stream.ts`、`use-chat-history.ts`、`use-chat-panels.tsx`、`chat-event-refresh.ts`、`workspace-timeline.ts`、`use-main-composer.ts`、`conversation-sidebar.tsx`、`personal-agent-entry.tsx`、`conversation-unread-badge.tsx` 及全局流订阅者 `hooks/use-global-message-toast.ts`）、后端 `apps/im-server/src/{threads.ts, messaging.ts}` 以及 iOS 源码（`ChatUnreadAnchor.swift`、`ThreadView.swift`、`ConversationView.swift`、`ThreadReplyWindow.swift`、`ChatTimelineReader.swift`）。
   - **现状定位准确的部分**：`use-thread-scroll.ts:428-467` 确实缺失 `following` 态高度增长守卫与 `lastClientHeight`；`thread-column.tsx:582` 确实直接传 `data.first_unread_message_id` 而未锁首屏；`use-message-read-boundary.ts:91` 确实无条件拦截 `id === lastReadRef.current` 且无 `ignoreFocus`；`message-bubble.tsx` `ThreadEntry` 与 `thread-unread-jump-pill.tsx` 确实未感知 `openThreadId`；`use-chat-stream.ts:273` 确实只修补 `fetching` 中的 `messagesQuery`；`apps/im-server/src/threads.ts:21` 确在流式完成后补写 `thread_deliveries` `unread=1`。
   - **发现的 3 项关键设计缺陷与 2 项接口缺口**：详见下方 `R1-C1`–`R1-C3`、`R1-W1`–`R1-W2`。
3. **架构、职责边界与复用判断**：
   - 架构方向符合 `AGENTS.md` 边界（纯客户端状态机与渲染投影，不新增后端协议或跨包依赖）。
   - **复用评估**：复用既有 `useUnreadAnchor` / `ChatUnreadAnchorState`、`useMessageReadBoundary`、`useThreadScroll` 与 `openThreadId` 投影优于另起第二套分隔线或修改服务端权威未读状态，方案方向正确。
   - **职责修正建议**：实时流侧栏列表节流涉及双订阅者（`useChatStream` 与全局 `useGlobalMessageToast`），必须统一由两条订阅路径共同遵守“当前正打开话题不走 `immediate=true` 抢刷列表”，否则单边去抖会被另一订阅者击穿（见 `R1-C3`）；话题在途已读保护应归属在 `ChatWorkspacePage` 级按 `rootId` 追踪，而非挂在即将卸载的 `ThreadColumn` 内（见 `R1-W1`）。
4. **原型边界与前端体验设计模式核对**：
   - 按 `frontend-experience-review/references/prototype-and-runbook.md#原型的判断范围` 核验：本单复用既有聊天双栏布局、既有克制分隔线（`UnreadBoundaryDivider` / `ChatUnreadDividerView`）、既有 `ThreadEntry` / `ThreadUnreadJumpPill` / `ScrollToBottomPill` 视觉样式，无新增信息组织或需要通过画面对齐的布局决定，不生成 `prototype.html` 符合原型边界规定。
5. **五端对齐矩阵与 delta-spec 核对**：
   - `design.md` 的 `## 五端对齐矩阵` 包含全部 5 个精确平台名（`Web`、`Desktop (macOS)`、`Desktop (Windows)`、`iOS`、`Node (macOS / Windows / Linux)`）、合法处置方式与非空理由/验证投影，符合 `scripts/docs_check.py` 与 `scripts/check_platform_parity.py` 规则（`Web` 标 `native-sync` 更贴切，见 `R1-R2`）。
   - `specs/im/web-chat-ux.md` 正确锚定 `docs/specs/im/web-chat-ux.md`，2 个 `MODIFIED` Requirement 标题与 canonical spec 逐字一致，完整保留了原有全部 5 条仍适用的 Scenario 并以增量方式扩展（且准确移除了与「本人发送翻篇」冲突的「访问期锁定」措辞）。
   - `specs/im/ios-client.md` 正确锚定 `docs/specs/im/ios-client.md`，`MODIFIED` Requirement 标题与 canonical spec 逐字一致，完整保留原有 2 条 Scenario 并新增停留期间阅读书签 Scenario，无过度约束实现细节导致误判回归的条款。
6. **审查安排、关键旅程录屏与 Milestone 核对**：
   - `本次审查安排` 选定 `change-code-review` + `frontend-experience-review`，结合 Vitest、iOS XCTest 与隔离栈（`e2e-up.sh`）无头浏览器实测，覆盖范围与风险匹配；本单不涉及模型工具/Context/Skill 决策逻辑，无需 `agent-context-review`。
   - **录屏缺口**：`关键旅程录屏` 填写「不录」与 `docs/development/journey-recording.md` 不符（本单核心解决瞬闪、跟底掉浏览态、关栏滚主聊不弹胶囊、上翻夹书签等静态截图难以证明的动态交互问题），列为 `R1-W3`。
   - `milestones/M1/.gitkeep` 存在，单 Milestone 拆分合理，退出标准拆分了 `[reviewer]` 与 `[worker]`；需同步补齐遗漏文件（`use-global-message-toast.ts`、`ThreadReplyWindow.swift`）和录屏产出要求。

### 历史问题闭环

本轮为 Round 1 首次独立审查，无历史遗留 issue。

### Issues

#### CRITICAL

- **`R1-C1`**：决策 4（`WeakSet<ListMessagesResult>` 标记快照跳过 `reset`）会导致切换会话再返回时热缓存失效、主聊天空白，且 `setQueriesData` 会污染 `visitUnreadBaselineRef`
  - **具体位置**：`design.md` §关键决策 4、§风险与回退 风险 3
  - **证据**：
    1. `src/IM/frontend/src/features/chat/use-chat-history.ts:214-240` 在切换 `conversationId` 时先清空 `streamState`（`dispatch({ type: "reset", conversationId, timeline: [] })`）并将 `hasMoreHistory` 重置为 `null`；随后 `use-chat-history.ts:242-284` 依赖 `messagesQuery.data` 的热缓存对象再次执行 `dispatch({ type: "reset", ... })` 秒开渲染已读历史。按 `design.md` 当前方案“遇到标记快照仅同步 `unreadThreads`（不重跑 `reset`）”，一旦会话 A 的缓存对象 `page1` 被 `conversation.read` 修补并加入 `WeakSet`，用户切往会话 B 再切回会话 A 时，`messagesQuery.data` 仍是同一个在 `WeakSet` 中的 `page1`，`use-chat-history.ts` 会直接跳过 `reset`，导致 `streamState.timeline` 保持为空、`hasMoreHistory` 保持 `null` 直至网络重拉完成。
    2. `queryClient.setQueriesData` 默认将 `dataUpdatedAt` 更新为 `Date.now()`；`use-chat-history.ts:288-296` 用 `messagesQuery.dataUpdatedAt > visitUnreadBaselineRef.current.dataUpdatedAt` 判定首拉是否新鲜。若刚切入会话 A、首次网络拉取仍在途时收到某话题的 `conversation.read` 触发 `setQueriesData`，会错误满足新鲜条件并锁存热缓存里陈旧的 `first_unread_message_id`。
    3. `src/IM/frontend/src/features/chat/use-chat-stream.ts:264` 仅处理 `event.payload.conversation_id === conversationIdRef.current` 的 `conversation.read`，若用户关掉话题后立即切走会话，晚到数十毫秒的 `conversation.read` 仍会漏修原会话已落袋缓存。
  - **未修后果**：破坏 `docs/specs/im/web-chat-ux.md`「Web 切换聊天保持会话界面和阅读位置」热缓存秒开契约（返回已读会话白屏闪烁），且可能在切入会话首拉未归时误锁旧未读锚点；快速切会话时仍会残留已读话题未读标。
  - **修订要求**：明确（1）`use-chat-history.ts` 仅在当前会话已完成水合（如 `streamState.conversation_id === conversationId && hasMoreHistory !== null`）时才对 `WeakSet` 标记快照跳过 `reset`，新进入/切回会话时必须正常走 `reset` 消费修补后的热缓存；（2）修补已落袋缓存时显式保留原 `updatedAt`（`setQueryData(..., { updatedAt: query.state.dataUpdatedAt })`）并在 `initialUnreadAnchor` 判定中忽略元数据修补快照；（3）对任意会话的 `conversation.read`（含 `thread_root_message_id`）均修补其 `["chat", "messages", cid]` 缓存，同时仅在 `cid === conversationIdRef.current` 时派发活跃 `streamState` 更新。

- **`R1-C2`**：决策 5 的 `clearBookmark()` 在 Web 与 iOS 上均无法清除「带着历史未读进入」的旧书签分隔线，会在下一次渲染/评估时立即复活
  - **具体位置**：`design.md` §关键决策 5、§接口与数据流 1 & 4
  - **证据**：
    1. **Web (`src/IM/frontend/src/features/chat/components/use-unread-anchor.ts:302-304, 318-321`)**：整次访问期 `useChatHistory` 与 `ThreadColumn` 传入的 `firstUnreadMessageId` 始终保持锁存的首屏值（如 `"m10"`）。若 `clearBookmark()` 仅清除 `latchedDividerRef.current = null` 与 `latchedDividerId = null`，下一次渲染第 303 行 `latchedDividerId ?? (!hasExplicitTarget && typeof firstUnreadMessageId === "string" ? firstUnreadMessageId : null)` 会**立刻同步复活 `"m10"`**，随后第 318 行 `if (typeof firstUnreadMessageId === "string" && latchedDividerRef.current === null)` 又会将其重新锁入 `latchedDividerRef` 与 `latchedDividerId`。
    2. **iOS (`src/IM/ios/NanoIM/Features/Chat/ChatUnreadAnchor.swift:92-95` 与 `design.md` §接口与数据流 4)**：`design.md` 规定 `evaluate` 仅在 `phase != .skipped || !serverHydrated` 时被动锁存 `firstUnreadMessageID`。但带着历史未读进入并完成首屏定位后，状态机处于 `phase == .anchored`（依然满足 `phase != .skipped`！）。调用 `clearBookmark()` 清空 `entryFirstUnreadID` 后，一旦本人发送新消息使 `loadedMessageIDs` 变化并触发 `evaluate`，`phase != .skipped` 为真，旧的 `firstUnreadMessageID` 会立刻被重新写回 `entryFirstUnreadID`。
    3. **iOS 发送接线缺口**：`src/IM/ios/NanoIM/Features/Chat/ConversationView.swift` 的发送入口位于独立子视图 `ConversationComposerSection`（lines 1371, 1523 `enqueueSend`, 1567 `enqueueStickerSend`, 1691 `enqueueSend(textOnly: true)`），不持有父视图 `ConversationView` 的 `unreadAnchor`；`ThreadView.swift:1189` 的贴纸发送 `enqueueThreadStickerSend` 也不经过 `send()`。
  - **未修后果**：带着历史未读进入会话或话题后，用户发新消息时旧「以下为新消息」书签无法清除（立即复活或压根未触发清除），直接违反 `spec.md` 场景 5 与验收标准「本人发送新消息后旧书签自然翻篇」。
  - **修订要求**：（1）Web `useUnreadAnchor` 与 iOS `ChatUnreadAnchorState` 引入按 visit 重置的单调布尔位（如 `entryUnreadConsumed`），保证进门 `firstUnreadMessageId` 最多只允许消费/锁存一次，一旦被锁存或被 `clearBookmark()` 翻篇，永不再从 `firstUnreadMessageId` 回退或重锁（同步约束 Web 第 303 行仅在未消费前同步暴露首帧分隔线）；（2）明确 iOS `ConversationComposerSection` 回调 `ConversationView`（覆盖普通/纯文本/贴纸发送）以及 `ThreadView` 贴纸发送路径均触发 `clearBookmark()`。

- **`R1-C3`**：决策 1 遗漏第二条全局实时流订阅者 `useGlobalMessageToast` 的立即列表刷新，且未闭环侧栏会话行（含 PA 置顶行）扣除 `openThreadId` 时的异步竞态与话题 B 保护
  - **具体位置**：`design.md` §现状分析、§关键决策 1、§接口与数据流 3、§Milestones M1 范围
  - **证据**：
    1. 全局 AppShell 挂载的 `src/IM/frontend/src/features/chat/hooks/use-global-message-toast.ts` 与 `useChatStream` 并列订阅 `subscribeUserStream`，在收到话题事件时 4 处直接调用 `scheduleChatList(queryClient)`（默认 `immediate = true`）：lines 422、476、557、578（其中 lines 422、557 甚至早于 `viewingConversation` 判定，lines 476、578 在 `viewingConversation === true` 时同样执行）。在 `chat-event-refresh.ts:39-47` 中，`scheduleChatList(client, true)` 会清掉先前 250ms 定时器并用 `queueMicrotask` 立即触发 `GET /conversations`，直接击穿 `useChatStream` 的 `scheduleChatList(client, false)` 去抖。
    2. `GET /conversations` 在 ~10ms 内返回 `unread_thread_count: 1` 时，`chat-event-refresh.ts:112` 的 `threadRefresh` 带有 120ms 去抖，此时本地 `unreadThreads` 仍未刷新（尚未包含 `openThreadId`）。`design.md` 仅概括“在渲染层对当前活跃会话扣除已被右侧打开的 `openThreadId` 话题未读数”，未给出无竞态的精确投影公式：若仅当 `openThreadId ∈ unreadThreads` 才减 1，在上述 120ms 窗口内仍会瞬闪 `话题 1`；若只要 `openThreadId != null` 就盲减 1，当话题 A 已读而同会话话题 B 未读时，会误把话题 B 的 `话题 1` 隐藏（违反场景 4）。
    3. `src/IM/frontend/src/features/chat/chat-workspace-page.tsx:501` 中 `PersonalAgentEntry` 直接从 `localConversations` 取会话对象（不经过 `ordinaryConversations`），`design.md` 未覆盖 PA 置顶行投影，而 `specs/im/web-chat-ux.md` 明确要求覆盖常规会话行与置顶个人助手入口。
  - **未修后果**：打开话题 A 实时收回复时，`useGlobalMessageToast` 立即拉回新未读，侧栏普通会话行或 PA 置顶行继续瞬闪 `话题 1`；或在并存未读话题 B 时误消话题 B 的侧栏未读角标。
  - **修订要求**：（1）将 `use-global-message-toast.ts` 纳入改动范围，当 `viewingConversation && threadRootId`（当前正查看该打开话题）时改为 `scheduleChatList(queryClient, false)`，防止击穿去抖；（2）在 `ChatWorkspacePage` 给出统一且同时覆盖 `ordinaryConversations` 与 `PersonalAgentEntry` 的侧栏投影公式：当前活跃会话在历史已就绪后，直接以过滤 `openThreadId`（及在途关闭已读根）后的权威 `unreadThreads` 长度作为投影 `unread_thread_count`（并按差值调整 `unread_count`、保留 `main_unread_count` 不变），从根上避免 `conversations` 先于 `listUnreadThreads` 返回时的竞态闪现且绝不误伤话题 B。

#### WARNING

- **`R1-W1`**：`ThreadColumn` 关闭补清与在途未读保护的组件接口边界未闭合（`MessagePane` `Escape` 跨组件调用缺失、话题 `onReadMessage` 缺少 `rootId` 与自动在途 `POST /read` 竞态）
  - **具体位置**：`design.md` §关键决策 1 & 3、§接口与数据流 2 & 3
  - **证据**：
    1. `src/IM/frontend/src/features/chat/components/message-pane.tsx:362-378` 的 `Escape` 处理器位于父组件 `MessagePane`，直接调用 `closeThread()`，而 `flushReadOnClose()` 定义在子组件 `ThreadColumn` 的 `useThreadScroll` 中；`design.md` 未说明父子间如何跨边界调用（如 `ThreadColumn` 注册 `flushReadOnClose` 回调 ref 或 `useImperativeHandle`）。此外 `use-chat-panels.tsx:177` 点击任务栏也会直接调用 `closeThread()`，需明确是否归入同一关闭收敛语义。
    2. `chat-workspace-page.tsx:626-635` 的 `onReadMessage(messageId)` 不携带 `rootId`，且若用户在底部实时看完时自动上报的 `POST /read` 恰好仍在途，紧接着点 `×` 触发的 `flushReadOnClose()` 会因 `id === inFlightRef.current`（`use-message-read-boundary.ts:91`）早退而不创建新 Promise；若在途保护仅绑定 `flushReadOnClose()` 新建的 Promise，关闭瞬间仍会闪出未读跳转胶囊。
    3. `use-chat-stream.ts:372` 的 `subscribeUserStream` `useEffect` 依赖数组仅为 `[queryClient]`，透传 `openThreadId` 必须通过 `RefObject<string | null>`（对齐 `conversationIdRef`），且 `MessagePane.onThreadOpenChange` 当前仅回传 `boolean`，需明确活跃 `openThreadId` 的单一权威来源。
  - **未修后果**：实施阶段容易漏接 `Escape` 关闭补清，或在“贴底看完立刻点 `×`”竞态窗口内仍出现未读胶囊闪现，或 `useChatStream` 捕获陈旧闭包 `openThreadId`。
  - **修订要求**：明确（1）`MessagePane` 与 `ThreadColumn` 间 `flushReadOnClose` 的 ref 注册接线（确保顶栏 `×`/`←` 与 `MessagePane` `Escape` 走同一 `requestCloseThread()`）；（2）在 `ChatWorkspacePage` 按 `rootId` 追踪**所有**在途话题 `POST /read` Promise（无论自动上报还是关闭补清发起，提供 `onReadThreadMessage(rootId, messageId)` 或等效参数），失败立释、成功或收到 `conversation.read` 收敛；（3）`useChatStream` 通过 `openThreadIdRef` 读取当前打开话题。

- **`R1-W2`**：iOS 决策 6 依赖的实时 `unreadCount` 在 `ThreadReplyWindow` 中并不存在，且遗漏 `ThreadReplyWindow.swift` 改动范围与 `ConversationView` 书签触发条件差异
  - **具体位置**：`design.md` §现状分析、§关键决策 6、§接口与数据流 4、§Milestones M1 范围
  - **证据**：
    1. `src/IM/ios/NanoIM/Features/Chat/ThreadReplyWindow.swift:63-67` 仅在首次 `!hasCapturedInitialUnread` 时冻结记录 `initialUnreadCount`，后续 `applyLive` 刷新收到群聊流式完成的新 `ThreadPage.unread_count` 时不会更新实时未读计数；`ThreadView.swift:214` 也已注明 `root.thread?.unread_count` 可能陈旧或为 nil。`design.md` 要求 `ThreadView.threadWatermarkTrigger` 校验 `unreadCount > 0` 并配已尝试令牌防循环，却未将 `ThreadReplyWindow.swift` 纳入现状分析、接口设计或 M1 范围。
    2. `src/IM/ios/NanoIM/Features/Chat/ConversationView.swift:891` 当前在 `trackUnseenIncomingMessages` 中使用 `scrollState.showLatest`（离开底部超过胶囊阈值），而非 `!scrollState.atBottom || phase != .active`。若用户小幅上翻离开底部但未达 `showLatest` 阈值，或应用处于非激活态，两者判定不同，需在设计中明确区分书签判定与胶囊计数判定。
  - **未修后果**：iOS 实施者按设计修改 `ThreadView.swift` 时无实时 `unreadCount` 与刷新令牌可用，易误用冻结的 `initialUnreadCount` 导致同尾消息流式完成新增未读重报失效；主聊轻微上翻或后台来消息可能漏画阅读书签。
  - **修订要求**：将 `ThreadReplyWindow.swift` 纳入 `design.md` 涉及范围与 M1 范围，明确其在每次 `applyLive` 同步更新 `latestUnreadCount` 与单调 `unreadRefreshEpoch`（当 `unread_count > 0` 时递增）供 `ThreadView.threadWatermarkTrigger` 消费并防循环；同时明确 `ConversationView` 实时书签按 `!scrollState.atBottom || phase != .active` 触发。

- **`R1-W3`**：`关键旅程录屏` 声明为「不录」，与本单显著的动态界面可见影响及项目录屏规范不符
  - **具体位置**：`design.md` §本次审查安排（`关键旅程录屏` 行）
  - **证据**：
    - `change-design-reviewer/SKILL.md` 规定：“按关键旅程录屏核对录屏计划与可见影响是否相称：有可见旅程却写不录、或无可见面却安排录屏，均作为 WARNING。”
    - `docs/development/journey-recording.md` 明确将“截图拍不出的闪烁、跳动、空白或点击无反应；切换聊天时的残影；小范围界面与文案修正”归类为需要录屏（**前后对照 / 短旅程录屏**），而「不录」仅适用于评测/CI/内部重构/后端修复等“可见旅程不变”的变更。
    - 本单的核心用户价值恰是静态截图无法充分证明的连续动态体验：侧边话题底部收流式增高回复持续跟底、左侧主聊与会话行不瞬闪 `话题 1`、关闭侧栏后滚动主聊天绝不弹出未读话题跳转胶囊、上翻看旧消息不抢滚且夹单根书签、本人发送后书签翻篇。
  - **未修后果**：验收交付仅剩静止截图，审阅者无法从真实视频流中确认无瞬闪、无掉跟底、关栏滚主聊无胶囊等核心动态结果。
  - **修订要求**：将 `关键旅程录屏` 更新为在 M1 隔离真栈（`e2e-up.sh`）同一 Playwright 现场录制 1 条紧凑的 Web 关键交互录屏（覆盖开侧栏实时收回复无左侧未读与瞬闪 → 关栏滚主聊无跳转胶囊 → 上翻收新回复夹单根书签且不抢滚 → 本人发送翻篇），保存至 `~/.cache/nano-evidence/journeys/feat-1268-open-thread-unread-and-reading-bookmark/` 并按规范在最终回复中交付路径与章节。

### Recommendations

- **`R1-R1`**：`Runbook for Reviewer` 中 iOS 测试命令请勿写 `swift test`——`src/IM/ios/` 为 Xcode 工程（`NanoIM.xcodeproj`），不存在 `Package.swift`。建议改为明确命令：`NANO_IOS_SIMULATOR_ID=<udid> NANO_IOS_BUILD_ROOT=/tmp/nano-ios-build-feat1268 ./src/IM/ios/scripts/build.sh unit-test`（或 `-only-testing:NanoIMTests/ChatUnreadAnchorTests`）。
- **`R1-R2`**：`## 五端对齐矩阵` 中 `Web` 行的 `处置方式` 建议改为 `native-sync`（与 `Desktop (macOS)` / `Desktop (Windows)` 的 `shared` 形成准确分工；虽然 `shared` 当前可通过 `scripts/check_platform_parity.py`，但 Web 是实际修改前端源码的一端）。
- **`R1-R3`**：`use-thread-scroll.ts` 补齐 `ResizeObserver` 跟底保护时（lines 591-597），建议除 `scroller.scrollHeight !== state.lastScrollHeight` 外一并检查 `scroller.clientHeight !== state.lastClientHeight`（覆盖多行输入或待发附件条展开压扁可视区高度导致 `distanceFromBottom` 增大的场景），重贴底后同步调用 `scheduleScrollReadBoundary()`。
- **`R1-R4`**：`useMessageReadBoundary` 落地 `unreadRetryToken`（决策 6）时，注意 `use-message-read-boundary.ts:77` 的 `isRegressingWatermark(nextId)` 当前在 `prevId === nextId` 时返回 `true`，且第 161 行 `useEffect` 依赖数组未包含 `unreadRetryToken`；实施时需在同 ID 新令牌重报分支显式放行等值检查，并将 `unreadRetryToken` 加入触发 `useEffect` 的依赖项。

### Author Resolutions (Round 1)

- **`R1-C1`** (`accepted`): 修订 `design.md` §关键决策 4、§接口与数据流 4 与 §风险与回退 风险 3：① `use-chat-stream.ts` 对任意会话的 `conversation.read`（含 `thread_root_message_id`）均修补其 `["chat", "messages", cid]` 已落袋及在途缓存，仅对当前会话派发活跃 `streamState`；② 写回已落袋缓存时显式传入 `{ updatedAt: query.state.dataUpdatedAt }` 并标记入 `UNREAD_METADATA_PATCHED_PAGES` `WeakSet`；③ `use-chat-history.ts` 仅在当前会话已完成水合（`streamState.conversation_id === conversationId && hasMoreHistory !== null`）时跳过 `WeakSet` 快照的 `reset`（切走再切回时照常水合热缓存），且 `initialUnreadAnchor` 副作用忽略 `WeakSet` 标记快照。
- **`R1-C2`** (`accepted`): 修订 `design.md` §关键决策 5 与 §接口与数据流 1 & 5：① Web `useUnreadAnchor` 与 iOS `ChatUnreadAnchorState` 均增加按 visit 重置的 `entryUnreadConsumed` 单调布尔位，保证进门 `firstUnreadMessageId` 最多消费一次，一旦锁存或 `clearBookmark()` 翻篇绝不从首屏值复活；② 明确 iOS `ConversationComposerSection` 新增 `onDidEnqueueSend` 回调覆盖普通/纯文本/贴纸发送，及 `ThreadView` 文本与贴纸发送路径均调用 `clearBookmark()`。
- **`R1-C3`** (`accepted`): 修订 `design.md` §现状分析、§关键决策 1、§接口与数据流 4 与 §Milestones M1：① 将 `hooks/use-global-message-toast.ts` 纳入改动范围，对 `viewingConversation && threadRootId` 的全部 4 处 `scheduleChatList` 调用统一改为 `immediate = false` 去抖；② 在 `ChatWorkspacePage` 给出同时覆盖 `ordinaryConversations` 与 `PersonalAgentEntry` 的权威 `unreadThreads` 过滤投影公式，避免 `GET /conversations` 早于 `listUnreadThreads` 返回时的竞态闪现且不误消同会话话题 B。
- **`R1-W1`** (`accepted`): 修订 `design.md` §关键决策 1 & 3、§接口与数据流 3 & 4：① 明确 `ThreadColumn` 向 `MessagePane` 注册 `flushReadOnClose` 回调 ref（并透传至 `ChatWorkspacePage` 覆盖 `×`/`←`/`Escape`/切任务栏全部关闭入口）；② `ChatWorkspacePage` 通过 `onReadThreadMessage(rootId, messageId)` 按 `rootId` 追踪所有在途话题 `POST /read`（含自动上报与关闭补清）形成 `pendingReadThreadIds`；③ `useChatStream` 通过 `openThreadIdRef` 读取当前打开话题。
- **`R1-W2`** (`accepted`): 修订 `design.md` §现状分析、§关键决策 5 & 6、§接口与数据流 5 与 §Milestones M1：将 `ThreadReplyWindow.swift` 纳入改动范围，新增实时 `latestUnreadCount` 与单调 `unreadRefreshEpoch` 供 `ThreadView.threadWatermarkTrigger` 防循环重报；明确 iOS `ConversationView` 实时书签以 `!scrollState.atBottom || phase != .active` 触发，与 `scrollState.showLatest` 解耦。
- **`R1-W3`** (`accepted`): 修订 `design.md` §本次审查安排与 §Milestones M1：将 `关键旅程录屏` 改为在隔离真栈（`e2e-up.sh`）同一无头 Playwright 现场以 `1440×900` 录制 1 条紧凑关键旅程视频并保存至 `~/.cache/nano-evidence/journeys/feat-1268-open-thread-unread-and-reading-bookmark/`。
- **`R1-R1` / `R1-R2` / `R1-R3` / `R1-R4`** (`accepted`): 一并采纳——更正 Runbook 中 iOS Xcode `build.sh unit-test` 命令、`五端对齐矩阵` 中 `Web` 改标 `native-sync`、`use-thread-scroll.ts` `ResizeObserver` 同步覆盖 `clientHeight` 变化并触发 `scheduleScrollReadBoundary()`、`useMessageReadBoundary` 明确放行同 ID 新令牌的 `isRegressingWatermark` 等值检查并将 `unreadRetryToken` 加入 `useEffect` 依赖。

---

## Round 2

### Metadata

- **reviewer**: `change-design-reviewer` (independent Gate 2 subagent)
- **target**: `docs/changes/feat-1268-open-thread-unread-and-reading-bookmark/design.md`（并核验未变更文件 `spec.md`、`specs/im/web-chat-ux.md`、`specs/im/ios-client.md`、`milestones/M1/.gitkeep`）
- **review_mode**: `delta`
- **mode_reason**: 本轮仅针对 Round 1 全部 6 项问题及 4 项建议对 `design.md` 做了有界修订（§现状分析、§架构总览、§关键决策 1–6、§接口与数据流 1–5、§五端对齐矩阵、§本次审查安排、§风险与回退、§Runbook for Reviewer、§Milestones M1）；`spec.md`、两份 `delta-spec` 与 Milestone 划分均未变更，按 `delta` 模式核验所有历史问题闭环与修订波及面。
- **started_at**: `2026-12-31T13:56:28+09:00`
- **completed_at**: `2026-12-31T13:57:10+09:00`
- **duration**: `42s`

### Verdict

**Approved** — **0 CRITICAL / 0 WARNING**（另有 1 条可选 Recommendation）

### Coverage 与证据

1. **未受影响项保留（`retained_from: Round 1`）**：
   - `spec.md`、`specs/im/web-chat-ux.md`、`specs/im/ios-client.md`、`milestones/M1/.gitkeep` 经时间戳与内容核对自 Round 1 以来未变更，沿用 Round 1 覆盖结论（需求清晰无实现细节泄漏、canonical 标题精确匹配、既有 Scenario 完整保留、原型边界不需生成 `prototype.html`）。
2. **本轮修订与波及面核查（`design.md`）**：
   - 核验了修订后的 6 项关键决策与 5 项模块接口：双流订阅去抖与权威 `unreadThreads` 统一投影（覆盖普通会话行与 `PersonalAgentEntry`）、父子 `flushReadOnClose` 跨组件 ref 接线与 `ChatWorkspacePage` 级 `pendingReadThreadIds` 全量在途保护、`conversation.read` 跨会话保留 `updatedAt` + 已水合判定防热缓存重入失效、Web/iOS `entryUnreadConsumed` 单调消费位防进门书签复活与全路径发送翻篇、`ThreadReplyWindow` 实时 `latestUnreadCount` + `unreadRefreshEpoch` 单次令牌重报，均与实际源码组装入口闭合，未引入新缺陷或跨端矛盾。
   - 核验了修订后的 `## 五端对齐矩阵`（`Web` 为 `native-sync`，`Desktop (macOS)`/`Desktop (Windows)` 为 `shared`，`iOS` 为 `native-sync`，`Node (macOS / Windows / Linux)` 为 `platform-exempt`）与 `## 本次审查安排`（含隔离栈 `1440×900` 关键旅程录屏方案），均符合项目规范。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` | `design.md` §关键决策 4、§接口与数据流 4、§风险与回退 风险 3：对任意会话 `conversation.read` 修补在途与已落袋 `["chat", "messages", cid]` 缓存且显式保留原 `{ updatedAt: query.state.dataUpdatedAt }`；`use-chat-history.ts` 仅在已水合（`streamState.conversation_id === conversationId && hasMoreHistory !== null`）时跳过 `WeakSet` 快照的 `reset`（切走再切回照常水合热缓存），且 `initialUnreadAnchor` 忽略 `WeakSet` 标记快照不污染 `visitUnreadBaselineRef` | **closed** |
| `R1-C2` | `accepted` | `design.md` §关键决策 5、§接口与数据流 1 & 5：Web `useUnreadAnchor`（`entryUnreadConsumedRef`）与 iOS `ChatUnreadAnchorState`（`entryUnreadConsumed`）均引入按 visit 重置的单调布尔位，保证进门 `firstUnreadMessageId` 最多消费一次且经 `clearBookmark()` 翻篇后绝不复活（即使 iOS `phase == .anchored`）；补齐 iOS `ConversationComposerSection` `onDidEnqueueSend`（普通/纯文本/贴纸）及 `ThreadView` 贴纸发送翻篇接线 | **closed** |
| `R1-C3` | `accepted` | `design.md` §现状分析、§关键决策 1、§接口与数据流 4、§Milestones M1：将 `hooks/use-global-message-toast.ts` 纳入范围并对 `viewingConversation && threadRootId` 全部 4 处 `scheduleChatList` 改为 `immediate = false` 去抖；在 `ChatWorkspacePage` 明确同时作用于 `ordinaryConversations` 与 `PersonalAgentEntry` 的 `visibleUnreadThreads` 纯投影公式（兼顾防瞬闪与保护同会话未读话题 B） | **closed** |
| `R1-W1` | `accepted` | `design.md` §关键决策 1 & 3、§接口与数据流 3 & 4：明确 `ThreadColumn` 向 `MessagePane` 注册 `registerFlushReadOnClose` 并透传至 `ChatWorkspacePage`，统一覆盖顶栏 `×`/`←`、`MessagePane` `Escape` 与 `use-chat-panels.tsx` 切任务栏关闭；`ChatWorkspacePage` 通过 `onReadThreadMessage(rootId, messageId)` 按 `rootId` 追踪所有在途话题 `POST /read`（含自动上报与关闭补清）形成 `pendingReadThreadIds`；`useChatStream` 通过 `openThreadIdRef` 读取当前打开话题 | **closed** |
| `R1-W2` | `accepted` | `design.md` §现状分析、§关键决策 5 & 6、§接口与数据流 5、§Milestones M1：纳入 `ThreadReplyWindow.swift` 并在每次 `applyLive` 更新实时 `latestUnreadCount` 与单调 `unreadRefreshEpoch` 供 `ThreadView.threadWatermarkTrigger` 单次防循环重报；明确 iOS `ConversationView` 实时书签按 `!scrollState.atBottom || phase != .active` 触发，与 `scrollState.showLatest` 解耦 | **closed** |
| `R1-W3` | `accepted` | `design.md` §本次审查安排、§五端对齐矩阵、§Runbook for Reviewer、§Milestones M1：明确在 M1 隔离栈（`e2e-up.sh`）同一无头 Playwright 现场以 `1440×900` 录制 1 条覆盖 4 个核心动态阶段的紧凑 Web 关键旅程视频并保存至 `~/.cache/nano-evidence/journeys/feat-1268-open-thread-unread-and-reading-bookmark/`，交付口径符合 `docs/development/journey-recording.md` | **closed** |

（Round 1 全部 4 条可选建议 `R1-R1`–`R1-R4` 亦已由作者完整采纳落实。）

### Issues

无。

### Recommendations

- **`R2-R1`**：`design.md` §Runbook for Reviewer 中文档检查命令写为本机绝对路径 `/Users/czj/miniforge3/bin/python3 scripts/docs_check.py`，建议后续顺手改为环境无关写法（如 `python3 scripts/docs_check.py`，或按本机虚拟环境运行），避免把个人机器路径固化在长期文档中。
