# Design Review: feat-988-multiplatform-chat-ux-polish

## Round 1

### Metadata

- **Reviewer**: independent Gate 2 design reviewer (`change-design-reviewer`, subagent `3409b5c2-2d75-469b-8007-84dfccbd817e`)
- **Target**: `docs/changes/feat-988-multiplatform-chat-ux-polish/`（`spec.md`、`design.md`、`specs/im/web-chat-ux.md`、`specs/im/ios-client.md`）
- **review_mode**: `full`
- **mode_reason**: Round 1 首次全量 Gate 2 设计审查，覆盖现状断言、设计决定、用户约束、五端对齐矩阵、双份 delta-spec、前端体验与审查安排、Runbook 及 M1/M2 Milestones。
- **started_at**: `2026-12-16T13:44:39+0900`
- **completed_at**: `2026-12-16T13:49:59+0900`
- **duration**: `5m 20s`

### Verdict

**Issues Found** — `5 CRITICAL`, `4 WARNING`

---

### Coverage 与证据

本轮逐项对照工作区 `/Users/czj/Repos/nano-multiagent/.worktrees/feat-988-multiplatform-chat-ux-polish` 内的真实产品组装入口与 canonical specs 核实：

1. **现状断言与组装入口核实**：
   - Web 输入与拖放粘贴：已核实 `slash-candidates.ts`、`slash-picker.tsx`、`chat-composer.tsx`、`composer-mentions.ts`、`mention-picker.tsx`、`composer-controls.tsx`、`attachment-dropzone.tsx`、`use-attachment-upload.ts`、`message-pane.tsx`、`thread-column.tsx`。发现 `<ThreadColumn>` 实际挂载在 `<section className="chat-pane">` 内、与 `<div className="chat-pane-main">` 为兄弟节点（`message-pane.tsx:1348-1356, 1783`），导致方案将主区 Dropzone 挂在 `.chat-pane` 会与话题栏嵌套冲突（见 `R1-C5`）；`SlashPickerProps` 尚无 `isMobile` 且群 `/effort` 与光标后提及偏移未闭合（见 `R1-W4`）。
   - Web 草稿、侧栏与回底：已核实 `composer-draft-store.ts`、`providers.tsx`、`auth-store.ts`、`auth-session.ts`、`desktop-context.ts`、`desktop-update-drafts.test.tsx`、`conversation-sidebar.tsx`、`personal-agent-entry.tsx`、`chat-workspace-page.tsx`、`thread-unread-jump-pill.tsx`、`global.css`。发现 `providers.tsx:86-88` 在 `nextUserId === null` 时无条件清理存储会与 Web 刷新期冲突、且 Desktop `storageKey` 隔离未收口（见 `R1-C3`）；`PersonalAgentEntry` 被 `ordinaryConversations` 过滤在外而完全漏改（见 `R1-W1`）；`ThreadUnreadJumpPill` 在下方渲染 `.chat-thread-jump-wrap--below` 会与右下角回底胶囊撞位（见 `R1-W2`）；侧栏右键菜单缺视口钳制与外部/ESC 关闭（见 `R1-W3`）。
   - 双端「标为已读」服务端契约：已核实 `apps/im-server/src/messaging.ts:1837-1881, 1980-1996`、`apps/im-server/src/threads.ts:151-185`、`src/IM/ios/NanoIM/Features/Chat/UnreadThreadsResponse.swift`、`ChatStore.swift:2006-2015`。发现「缓存命中直接用」对非活跃会话会误用旧消息 ID、`unread-threads` 不含末条回复 ID 且 iOS `ChatStore.markRead` 存在 `guard selectedID == id` 守卫（见 `R1-C4`）。
   - iOS 输入与列表：已核实 `ChatText.swift`、`ConversationView.swift`、`ThreadView.swift`、`ChatListView.swift`、`ChatModels.swift`、`ChatTextTests.swift`。发现多词 Agent 名（如 `Plan Two` / `Personal Assistant`）不匹配 `@[^\s@]+`、群命令 `insertion` 重复前置 `@agentID`、缺 `skillMode` 导致 `/skill:<子串>` 失配、且修改 `end = selection.location` 会击穿既有 `ChatTextTests.testMentionSelectionAtCaretPreservesEmojiPrefixAndFollowingText`（见 `R1-C2`）；`ChatListView.preview(_:)` 返回 `String?` 无法直接承载强调色 `[草稿]`（见 `R1-W1`）。
2. **用户约束与既有契约**：
   - 保留 `DISTILL_ENTRY_ENABLED = false`、不改后端协议与 `packages/product-contracts`、不引入 DSH import 均符合 `AGENTS.md` 红线。
3. **Delta-spec 与 Canonical Spec 对照**：
   - `./scripts/docs-check` 通过（254 maintained Markdown sources, 77 required routes）。
   - `specs/im/ios-client.md` 锚定的 2 个 `MODIFIED` Requirement 标题与既有 Scenario 全部完整保留、无冲突。
   - `specs/im/web-chat-ux.md` 的 2 个 `MODIFIED` Requirement 完整保留原有 Scenario；但 `ADDED` 的「剪贴板粘贴常规文件」与 canonical `docs/specs/im/web-chat-ux.md:531-557` 未修改的「纯文本或非图片内容保持原粘贴行为」直接矛盾（见 `R1-C1`）。
4. **前端体验、原型边界、审查安排、录屏与 Runbook**：
   - 本次均为既有聊天组件的增量补齐，复用既有视觉体系与交互语言，不新建 `prototype.html` 符合原型边界；前端体验自明性与视觉协调的核心缺口（PA 置顶行缺失、底部双胶囊叠压、右键菜单裁切）已分别在 `R1-W1`/`R1-W2`/`R1-W3` 指出。
   - 审查安排覆盖 `change-code-review`（组 1）与共享 `--profile daily` 隔离活栈的 `frontend-experience-review` + `product-journey-review`（组 2），iOS 改动聚焦文本/筛选逻辑与既有菜单项绑定、以 `build.sh unit-test` 验证符合 `docs/development/frontend-experience.md` 验证深度表；Web 桌面关键旅程录屏计划与保存路径符合 `docs/development/journey-recording.md`；无 Agent Context 与一次性部署迁移影响。
5. **架构与复用独立判断**：
   - 复用 `composer-mentions.ts`、`composer-draft-store.ts`、`updateConversation`、`markConversationRead`、`ChatRowActions` 与抽离共享筛选函数（Web `filterSlashCandidates`、iOS `ChatText.filterMentionParticipants` 及共享命令过滤）方向正确，避免了 `ConversationView`/`ThreadView` 与 `ChatComposer`/`SlashPicker` 逻辑分叉。
   - 但有三处职责落点须修正：(a) 主聊天区拖放表面应落在兄弟容器 `.chat-pane-main` 而非父容器 `.chat-pane`；(b) Web `localStorage` 草稿清理应挂钩明确的登出/撤权生命周期（`sessionMode === "signed_out"` / `auth-store.clear`），不得依赖引导期 `nextUserId === null`；(c) 置顶 PA 入口（`PersonalAgentEntry`）应与 `ConversationSidebar` 共享草稿摘要与静音/标为已读回调，避免主会话入口掉队。
6. **Milestones 与五端对齐矩阵**：
   - 五端对齐矩阵 5 行平台名与处置方式合规，M1/M2 范围划分与串行依赖无文件写冲突；但需随上述问题同步补齐 `personal-agent-entry.tsx`、`providers.tsx`/`auth-store.ts` 与 iOS `ChatStore`/`ChatListView` 单测归属。

---

### 历史问题闭环

无（Round 1 首次审查）。

---

### Issues

#### `R1-C1` [CRITICAL] Delta-spec `specs/im/web-chat-ux.md` 与 canonical spec 既有粘贴条款直接冲突

- **位置**：`docs/changes/feat-988-multiplatform-chat-ux-polish/specs/im/web-chat-ux.md`（`## ADDED Requirements` → `Web IM 全聊天区支持文件拖放与剪贴板粘贴常规文件`），对照 `docs/specs/im/web-chat-ux.md` L531-L557。
- **证据**：canonical `docs/specs/im/web-chat-ux.md` 已有 Requirement `Web IM 聊天输入框支持把剪贴板图片加入待发附件`，其 Scenario `纯文本或非图片内容保持原粘贴行为`（L547-L550）明确约束：`WHEN 用户粘贴的剪贴板内容不包含图片` → `THEN 输入框保持浏览器原有粘贴行为，待发附件区不新增附件`。本次 delta 未对该既有 Requirement 做 `MODIFIED`，而是直接 `ADDED` 要求粘贴 PDF、文档、压缩包等常规文件进入上传队列。
- **未修后果**：归并后 canonical spec 将包含两条直接矛盾的规范，且既有图片粘贴的本地预览/上传蒙层/多图顺序/伴随文本剥离/失败重试条款无法自然延续到常规文件粘贴。
- **修订要求**：在 `specs/im/web-chat-ux.md` 中将 `Web IM 聊天输入框支持把剪贴板图片加入待发附件` 改为 `MODIFIED`（更新为覆盖剪贴板图片与常规允许文件，将「纯文本或非图片内容」收窄为「纯文本或不含文件的剪贴板内容」，并保留所有仍适用的预览、顺序、文本剥离与失败恢复 Scenario），再清晰承接全聊天区/话题栏拖放条款。

#### `R1-C2` [CRITICAL] iOS `@Agent /` 串联与 `ChatText.completion` 设计三处不闭合（多词 Agent、重复 `@Agent`、`/skill:<子串>` 与既有单测冲突）

- **位置**：`design.md` 关键决策 1（L67）、接口与数据流（L109-L114）、风险 3（L148）；对照 `src/IM/ios/NanoIM/Features/Chat/ChatText.swift`、`ConversationView.swift` L854-L868、`ThreadView.swift` L581-L609、`ChatTextTests.swift` L29-L38。
- **证据**：
  1. **多词 Agent 无法触发**：`design.md` L112 设计的正则 `(?:^|(?:^|\s)@[^\s@]+\s+)/([^\s/]*)\z` 禁止 `@` 后含空格，但 Nano 常见 Agent 名称含空格（如 `ChatTextTests.swift` L5 的 `Plan Two`、`--profile daily` 的 `Personal Assistant` / `Nano Growth`）。用户在 iOS 选中 `@Plan Two ` 后再打 `/` 将完全无法弹出命令面板。
  2. **群聊选中命令重复前置 `@agentID`**：`ConversationView.swift` L858 与 `ThreadView.swift` L590 对群聊所有命令的 `insertion` 都是 `ChatText.command(command.name, agentID: group.agent_id)`（形如 `@coder /compact`）。`design.md` 未在 iOS 端设计 `hasLeadingMention`（与 Web 不同），导致输入 `@Coder /` 后选中 `/compact` 会替换 `/` 为 `@coder /compact`，产出 `@Coder @coder /compact `。
  3. **`/skill:<子串>` 失配与既有单测直接冲突**：`spec.md` L62 明确要求 `/skill:rev` 命中目标 Skill，但 iOS `ChatText.completion` 未拆出 `skillMode` 与 `prefix`，导致 `query = "skill:rev"` 无法子串匹配 `"skill:change-code-review"`；同时，`design.md` 风险 3（L148）忽略了 `ChatTextTests.swift` L29-L38 的 `testMentionSelectionAtCaretPreservesEmojiPrefixAndFollowingText`（文本 `"👋 @planner tail"`、光标在 `"👋 @pl"`，断言替换后为 `"👋 @Plan Two tail"`），若无条件改为 `end = selection.location`，该测试会产出 `"👋 @Plan Two anner tail"` 并直接红测。
- **未修后果**：iOS 多词 Agent 群聊串联 `/` 失效、群命令插入重复提及、`/skill:` 子串搜不到、既有单元测试直接失败。
- **修订要求**：
  1. `ChatText.completion` 传入 `participants: [ActorRef]`（或复用 `mentionTargets`）匹配行首一个或多个合法 `@<name/id> `（含多词显示名）后的 `/(skill:)?([^\s/]*)\z`，并在 `Completion` 中携带 `skillMode: Bool` 与 `hasLeadingMention: Bool`（或记录前导目标 Agent）。
  2. `ConversationView` 与 `ThreadView` 抽离共享命令过滤与插入逻辑：当 `hasLeadingMention == true` 时，群命令只插入 `/<name>` 不再重复前置 `@<agentID>`（并对前导已指定 Agent 与所选命令来源不一致的情形给出明确规则）；`skillMode == true` 时仅过滤 Skill 并按 `skill.name` / `description` 子串匹配。
  3. 明确拍板 `ChatText.completion` 替换范围采用与 Web 一致的 `[start, selection.location)` 语义，并在风险 3 与 M1 中明确同步调整 `ChatTextTests.testMentionSelectionAtCaretPreservesEmojiPrefixAndFollowingText`（区分词尾补全与光标前插不吞后文），不再声称既有测试不受影响。

#### `R1-C3` [CRITICAL] Web `localStorage` 草稿持久化与 `AppProviders` 启动清理冲突，且 Desktop 存储隔离键与 `anon` 边界未收口

- **位置**：`design.md` 关键决策 3（L74-L76）、接口与数据流（L103-L104）；对照 `src/IM/frontend/src/app/providers.tsx` L65-L90、`src/IM/frontend/src/features/auth/auth-store.ts` L105-L148、`src/IM/frontend/src/desktop/desktop-context.ts` L228-L250、`src/IM/frontend/src/desktop/desktop-update-drafts.test.tsx` L50-L99。
- **证据**：
  1. `providers.tsx` L86-L88 在 `useAuthStore.subscribe` 中只要 `previousUserId === null && nextUserId === null` 就会调用 `clearDesktopComposerDraftStorage()`。浏览器刷新时初始状态即为 `user: null, sessionMode: "unknown"`，一旦 `hydrate()` 期间发生任何 `setState`（例如 `auth-store.ts` L138 重置 `hydrationError` 或短暂网络异常置 `hydrationError: true`），`clearDesktopComposerDraftStorage()` 就会被触发；若该函数直接清理 `localStorage`，普通刷新就会在登录态恢复前误删用户草稿。
  2. `design.md` L75 对 Desktop 仍停留在二选一（「继续保留既有 `sessionStorage`（或统一读 `localStorage` 并兼容迁移）」），未收口；同时仅写 `crewden:composer-drafts::${origin}::${userId}`，未区分 Desktop 固定回环 origin 需用 `desktopScopedKey` / `boot.storageKey` + `contextEpoch`（见 `desktop-update-drafts.test.tsx` L50-L85），也未禁止 `userId === null`（`anon`）落盘 `localStorage`。
- **未修后果**：Web 刷新偶发或弱网下直接清空用户草稿；Desktop 切服/Solo 与 Remote 串草稿或击穿既有 `desktop-update-drafts.test.tsx`。
- **修订要求**：
  1. 明确收口持久化策略：Desktop 保持既有 `sessionStorage` 热更新键（含 `imOrigin` + `contextEpoch` + `userId`，保持 `desktop-update-drafts.test.tsx` 契约）或同时按 `desktopScopedKey` + `userId` 落盘 `localStorage`（仅选定一种并写清键格式与清理规则）；普通 Web 仅在 `userId !== null` 时写入 `localStorage` 键 `crewden:composer-drafts::${window.location.origin}::${userId}`。
  2. 明确清理触发点：`providers.tsx` L86-L88 仅在 `state.sessionMode === "signed_out"` 时清空无 `userId` 的持久化草稿（或在 `auth-store.ts` `clear()` 且 `!options?.preservePersistence` 时与 `forgetChatListCache` 同源清理），确保 `sessionMode === "unknown"` 启动引导期永不误清。

#### `R1-C4` [CRITICAL] 双端「标为已读」存在陈旧缓存误标、话题末条回复 ID 获取链未闭合及 iOS `ChatStore.markRead` 守卫阻断

- **位置**：`design.md` 关键决策 5（L86）、接口与数据流（L115-L116）；对照 `apps/im-server/src/messaging.ts` L1837-L1881 & L1980-L1996、`apps/im-server/src/threads.ts` L151-L185、`src/IM/ios/NanoIM/Features/Chat/UnreadThreadsResponse.swift`、`src/IM/ios/NanoIM/Features/Chat/ChatStore.swift` L2006-L2015。
- **证据**：
  1. **陈旧缓存导致标已读失效**：`design.md` L86 提出「取最新一条主消息 ID（缓存命中直接用，否则请求 `limit=1`）」。但非当前活跃会话若曾被打开过，本地 React Query 缓存或 iOS `store.timelines[id]` 中保存的是离开前的旧消息列表；期间新到的未读消息并不在缓存中，直接用缓存末条 ID 调用 `POST /read` 只会提交旧水位，未读计数根本不会归零。
  2. **话题末条回复 ID 来源缺失**：`GET /im/v1/conversations/:id/unread-threads`（`threads.ts:169-174`、`UnreadThreadsResponse.swift:3-9`）仅返回 `root_message_id`、`unread_count`、`root_created_at`、`latest_reply_at`，不含末条回复 `message_id`；而 `POST /read` 传入 `root_message_id` 只更新主时间线（`messaging.ts:1852-1858`），不会清零话题未读。
  3. **iOS `ChatStore.markRead` 守卫拦截**：`ChatStore.swift` L2007 首行即 `guard selectedID == id`。在聊天列表对未打开会话执行「标为已读」时 `selectedID != id`，直接调用 `markRead` 会静默返回。
- **未修后果**：在最常见的「曾看过该会话 → 切走后收到新消息 → 侧栏标为已读」场景与「存在未读话题」场景下，点击「标为已读」均无法清零角标；iOS 列表标为已读直接失效。
- **修订要求**：
  1. 主时间线有未读时，对非当前已实时同步到最新态的会话直接请求 `GET /im/v1/conversations/:id/messages?limit=1&view=summary`（过滤 `item.type === "message"` 跳过 `agent_config_changed` 分界线，排除 `:relay:` 合成 ID）获取权威最新主消息 ID，不盲信陈旧本地消息缓存。
  2. 话题未读清理显式闭合链路：`GET /im/v1/conversations/:id/unread-threads` → 对每个 `root_message_id` 请求 `GET /im/v1/conversations/:id/threads/:root_id?limit=1`（已核实服务端按 `rowid DESC LIMIT 1` 返回最新回复）取 `items.at(-1)?.message.id` → 调用 `POST /im/v1/conversations/:id/read`（做好有界并发与单条失败容错）。
  3. iOS `ChatStore.markConversationAllRead(_ id:)` 抽离无 `selectedID == id` 限制的内部读边界提交辅助方法（保留 `readRequest()` / `isCurrent(request)` 账号代际校验、写回本地库并刷新 `conversations` 与 `unreadThreads[id]`）。

#### `R1-C5` [CRITICAL] Web 主聊天区拖放挂点选在 `.chat-pane` 会与 `ThreadColumn` 嵌套冲突，造成双遮罩与计数泄漏

- **位置**：`design.md` 关键决策 2（L71）、风险 1（L146）；对照 `src/IM/frontend/src/features/chat/components/message-pane.tsx` L1348-L1356 & L1783-L1826、`src/IM/frontend/src/features/chat/components/thread-column.tsx` L886。
- **证据**：在真实 JSX 结构中，`<ThreadColumn>`（`.chat-thread-column`）位于 `<section className="chat-pane">` 内部，与 `<div className="chat-pane-main">` 是同级兄弟元素。如果按 `design.md` L71 将主区 `AttachmentDropzone` 包裹 `.chat-pane`，拖入话题栏时 `dragenter`/`dragover`/`dragleave` 会沿 DOM 冒泡至外层 `.chat-pane`，导致主聊天区和话题栏同时显示拖放遮罩；若改在 `ThreadColumn` 拦截 `dragenter` 冒泡，则指针从主区滑入话题栏时外层 `dragCounterRef` 不会归零，主区遮罩会卡死常驻。
- **未修后果**：桌面分栏打开话题后拖放文件体验错乱（双遮罩同时亮起或遮罩卡死无法消失）。
- **修订要求**：主聊天区 `AttachmentDropzone` 必须包裹 **`.chat-pane-main`**（与 `ThreadColumn` 的 `.chat-thread-column` 严格平级互不嵌套），并确保 `AttachmentDropzone` 在 `disabled` 切换、会话切换、`window` `dragend`/`drop` 及非文件拖拽（如选区拖文字）时安全重置计数与遮罩状态。

---

#### `R1-W1` [WARNING] 遗漏 Web 置顶个人助手入口（`PersonalAgentEntry`）的 `[草稿]` 与右键操作，且 iOS `ChatListView.preview` 无法直接承载强调色 `[草稿]`

- **位置**：`design.md` 现状分析（L14、L19）、关键决策 3（L77-L78）、关键决策 5（L84-L85）、Milestones M2（L175）；对照 `src/IM/frontend/src/features/chat/chat-workspace-page.tsx` L713 & L2184-L2207、`src/IM/frontend/src/features/chat/components/personal-agent-entry.tsx`、`src/IM/ios/NanoIM/Features/Chat/ChatListView.swift` L21-L46, L104-L105, L226, L274。
- **证据**：
  1. Web 端 PA 会话被 `ordinaryConversations` 排除，单独由 `PersonalAgentEntry` 渲染。未纳入 `personal-agent-entry.tsx` 会导致用户最高频使用的个人助手对话在切走后不显示 `[草稿]`，且无法右键静音或标为已读（PA 固定置顶，无需置顶/取消置顶项）。
  2. Web `useComposerDraftPreviews` 未明确是否过滤 `thread/<cid>/<rootId>` 话题草稿键以及是否对纯空白草稿做 `trim()` 判定。
  3. iOS `ChatListView.preview(_ chat:)` 返回纯 `String?` 并兼作搜索匹配语料（L44），无法承载设计要求的「强调色 `[草稿]` 前缀」。需独立拆出草稿展示视图/辅助方法同时接入 `personalRow` 与 `conversationRow`（含 `trim` 过滤空白草稿，并明确待发照片/附件草稿时的兜底文案）。
- **未修后果**：Web 置顶 PA 入口行为与普通会话及 iOS 端割裂；iOS 实现要么丧失强调色 `[草稿]` 视觉层级，要么把 `[草稿]` 字面量污染进搜索语料。

#### `R1-W2` [WARNING] Web 回到底部胶囊未处理与底部 `ThreadUnreadJumpPill`（`--below`）的叠压冲突，且计数与上下文边界未明确

- **位置**：`design.md` 关键决策 5（L88-L89）；对照 `src/IM/frontend/src/features/chat/components/thread-unread-jump-pill.tsx` L124-L127、`src/IM/frontend/src/styles/global.css` L1505-L1522、`src/IM/ios/NanoIM/Features/Chat/ConversationView.swift` L303-L321。
- **证据**：`design.md` L89 误以为 `ThreadUnreadJumpPill` 仅位于顶部，而真实实现存在 `.chat-thread-jump-wrap--below`（`bottom: 12px` 水平居中，最大宽 `340px`）。在手机宽度（`390×844`）或桌面同时打开话题栏/任务栏时，底部居中的未读话题胶囊与右下角「↓ N 条新消息 / 回到底部」胶囊会发生重叠（对比 iOS `ConversationView.swift:303-321` 已显式用 `.bottomLeading` + 右侧让位避免与 `LatestMessagesButton` 叠压）。此外未写明 `unseenWhileScrolledUp` 排除初始水合、向上分页 prepend、本人发送和系统消息，以及 `showContext`（搜索跳历史上下文）场景下的协同策略。
- **未修后果**：在有下方未读话题且上翻历史时，两个浮动胶囊重叠遮挡彼此点击区；分页加载旧历史可能误增「新消息」计数。

#### `R1-W3` [WARNING] Web 侧栏右键菜单资格/视口钳制/关闭逻辑与 `Cmd+K` 可见项索引边界未收口

- **位置**：`design.md` 关键决策 4（L81）、关键决策 5（L85）；对照 `src/IM/frontend/src/features/chat/components/conversation-sidebar.tsx` L408-L454 & L548-L560、`src/IM/frontend/src/features/chat/components/message-pane.tsx` L1419 & L1978-L2057、`docs/specs/im/web-chat-ux.md` L669。
- **证据**：
  1. 现有 `.chat-sidebar-context-menu` 直接使用未钳制的 `left: x, top: y` 且仅在 `<aside onClick>` 关闭，扩充为 3 项后右键列表底部会被视口裁切，点击聊天正文区或按 `Escape` 也无法关闭。
  2. 右键菜单资格只笼统写「只读观察会话隐藏写入型菜单项」，未精确对齐既有契约：只读观察会话（`is_observer`）与未加入公开群（`is_member === false`）隐藏全部写操作，而历史只读私聊（`agent_private` / `agent_project_restricted`）与已解散群需保留个人置顶/静音；同时未说明 iOS 「标为已读」放在 `contextMenu` 还是兼入 `swipeActions`。
  3. `Cmd+K` 扁平数组 `searchItems` 未明确仅映射当前已渲染的联系人切片（默认最多 5 条，展开后全量），以及异步消息搜索结果返回时保持或钳制 `activeSearchIndex`。
- **未修后果**：侧栏底部菜单溢出不可点、菜单关不掉、历史只读私聊误失置顶/静音、`Cmd+K` 键盘向下翻到折叠隐藏联系人。

#### `R1-W4` [WARNING] Web `SlashPicker` / `ChatComposer` 串联边界遗漏（`isMobile` prop、多 Agent `/effort` 目标错配、选区与光标后提及偏移）

- **位置**：`design.md` 关键决策 1（L66、L68）、接口与数据流（L97-L100）；对照 `src/IM/frontend/src/features/chat/components/slash-picker.tsx` L10-L25、`src/IM/frontend/src/features/chat/components/chat-composer.tsx` L167-L195 & L253-L280。
- **证据**：
  1. `SlashPickerProps` 现有签名无 `isMobile`，接口段未声明透传 `isMobile`（对齐 `MentionPicker`），也未约定 `matchSlashTrigger` 仅在折叠选区（`selectionStart === selectionEnd`）下触发。
  2. 群聊输入 `@Coder /eff` 时，候选列表包含所有 Agent 的 `/effort`；若仅规定「前段已有 `@Agent` 就不重复前置」，用户选中 `@Planner` 的 `/effort` 将生成 `@Coder /effort `，静默发给错误 Agent。应明确按前导已绑定 Agent 过滤或替换对应前导提及。
  3. 当光标后还存在已绑定提及（如 `@Coder / @Reviewer 看看`）时，`handleSlashSelect` 替换 `[start, end)` 须同步平移后续 `draftMentions` 的 `start`/`end` 偏移。
- **未修后果**：群聊指定 Agent 调整推理档位时可能静默改错目标 Agent；光标前插 Slash 后破坏后段提及高亮与 wire 序列化。

---

### Recommendations

- **`R1-R1`**：`AttachmentDropzone` 在 `disabled`（只读会话）时，建议仍对带 `Files` 的 `dragover`/`drop` 调用 `e.preventDefault()` 并设 `e.dataTransfer.dropEffect = "none"`（不展示遮罩、不调用 `onAdd`），避免用户误拖文件到只读聊天时浏览器直接整页打开本地文件跳离应用。
- **`R1-R2`**：建议在 `Runbook for Reviewer` 中注明需在 `--profile daily` 现场确认或新建一个含 2+ Agent 的群聊用于验证 `@Agent /` 与未读话题标已读；在 M2 iOS 退出标准中明确补齐 `ChatStore.markConversationAllRead`（`selectedID != id` 下同时清零主未读与未读话题）与 `ChatListView` `[草稿]` 展示逻辑的原生单测。


### Author Resolutions

- **`R1-C1`（已采纳）**：已在 `specs/im/web-chat-ux.md` 将 `Web IM 聊天输入框支持把剪贴板图片加入待发附件` 改为 `MODIFIED`（覆盖图片与允许的常规文件，收窄非附件粘贴为「纯文本或不含文件的剪贴板内容」，并完整保留预览、蒙层、顺序、伴随文本剥离与失败恢复条款），同时将 `ADDED` 收窄为 `Web IM 全聊天区支持文件拖放`。
- **`R1-C2`（已采纳）**：已在 `design.md`、`spec.md` 与双份 delta-spec 中闭合三点：(1) iOS `ChatText.completion` 接收 `participants: [ActorRef]` 识别多词 Agent 名（如 `Plan Two` / `Personal Assistant` / `Nano Growth`）并携带 `skillMode`、`hasLeadingMention`、`leadingAgentID`；(2) 双端统一按「名称前缀 > 名称子串」过滤（兼容既有 `slash-picker.test.tsx:21-38`），`hasLeadingMention == true` 时不再重复前置 `@agentID` 且收敛前导 Agent 的专属命令；(3) 明确拍板严格 `[start, selection.location)` 替换语义，在风险 3 与 M1 中显式安排更新 `ChatTextTests.testMentionSelectionAtCaretPreservesEmojiPrefixAndFollowingText` 并新增中文光标前插回归测试。
- **`R1-C3`（已采纳）**：已在 `design.md` 拍板单一存储方案——Desktop 保持既有 `sessionStorage` 热更新键与 `desktop-update-drafts.test.tsx` 契约，普通 Web 仅在 `userId !== null` 时写 `localStorage` 键 `crewden:composer-drafts::${window.location.origin}::${userId}`（永不为 `anon` 落盘）；`providers.tsx` 仅在 `state.sessionMode === "signed_out"` 或切号时清理，启动引导期 `sessionMode === "unknown"` 绝不误清，并在 `auth-store.ts` `clear()` / `forgetComposerUser` / `forgetComposerConversation` / `resetComposerStores` 联动清理。
- **`R1-C4`（已采纳）**：已在 `design.md` 放弃依赖可能陈旧的本地消息缓存，明确双端「标为已读」均从服务端拉取 `messages?limit=1&view=summary`（跳过 divider 与 `:relay:`）及 `unread-threads` → `threads/:root_id?limit=1`（有界并发 ≤ 4 + 单条容错）提交 `POST /read`；iOS `ChatStore.markConversationAllRead(_ id:)` 抽离无 `guard selectedID == id` 限制的内部读边界提交辅助并保留代际校验与本地库更新。
- **`R1-C5` & `R1-R1`（已采纳）**：已将主区 `AttachmentDropzone` 挂点改为严格平级的 `.chat-pane-main`（绝不包裹 `.chat-pane`），移除 `ChatComposer` 内旧 Dropzone，补齐 `disabled`/scope 切换/`window` `dragend`/`drop` 计数重置及 `disabled` 态拦截 `Files` 默认跳转（`dropEffect = "none"`）。
- **`R1-W1`（已采纳）**：已纳入 Web `PersonalAgentEntry`（`[草稿]` + 右键静音/标为已读，无置顶）；明确 `useComposerDraftPreviews` 排除 `thread/` 键与 `trim()` 判空；iOS 保持 `ChatListView.preview(_:)` 纯文本用于搜索，另设独立 `draftPreview(_:)` 与强调色 `[草稿]` 展示视图接入 `personalRow` 与 `conversationRow`。
- **`R1-W2`（已采纳）**：已在 `design.md`、`spec.md` 与 `specs/im/web-chat-ux.md` 明确 `.chat-thread-jump-wrap--below` 在底部与右下角回底胶囊同屏时改为左下对齐并预留右侧避让空间（对齐 iOS `.bottomLeading`）；明确 `unseenWhileScrolledUp` 排除初始水合、分页 prepend、本人消息、系统消息与 `showContext` 历史加载。
- **`R1-W3`（已采纳）**：已补齐 Web 侧栏右键菜单的视口钳制与 `pointerdown`/`mousedown`/`Escape`/`scroll` 关闭、精确权限资格（隐藏 `is_observer` / `is_member === false`，保留 `agent_private` / `agent_project_restricted` 与已解散群置顶/静音）、iOS `ChatRowActions` 在 `contextMenu` 与 `swipeActions` 同步放「标为已读」，以及 `Cmd+K` `searchItems` 仅映射当前可见联系人切片并在异步消息返回时钳制 `activeSearchIndex`。
- **`R1-W4`（已采纳）**：已声明 `SlashPickerProps.isMobile`、`matchSlashTrigger` 要求折叠选区、群聊前导单 Agent 收敛 `/effort`（多/无前导 Agent 选中专属 `/effort` 时替换为目标 `@Agent`）以及 `handleSlashSelect` 平移光标后 `draftMentions` 偏移。
- **`R1-R2`（已采纳）**：已在 Runbook 补充在 `--profile daily` 确认/新建 2+ Agent 群聊说明，并在 M2 退出标准补齐 iOS `ChatStore.markConversationAllRead`（`selectedID != id`、主+话题未读）与 `ChatListView` `[草稿]` 单测要求。


---

## Round 2

### Metadata

- **Reviewer**: independent Gate 2 design reviewer (`change-design-reviewer`, subagent `3409b5c2-2d75-469b-8007-84dfccbd817e`)
- **Target**: `docs/changes/feat-988-multiplatform-chat-ux-polish/`（`spec.md`、`design.md`、`specs/im/web-chat-ux.md`、`specs/im/ios-client.md`）
- **review_mode**: `delta`
- **mode_reason**: 针对 Round 1 的全部 5 CRITICAL、4 WARNING 及 2 条 Recommendations 做了有界修订，核实每项闭环、波及的 `spec.md` / 双份 delta-spec / M1-M2 范围及治理校验；未受影响部分沿用 Round 1 证据。
- **started_at**: `2026-12-16T13:55:38+0900`
- **completed_at**: `2026-12-16T13:56:11+0900`
- **duration**: `33s`

### Verdict

**Approved** — `0 CRITICAL`, `0 WARNING`

---

### Coverage 与证据

- **本轮覆盖的修订与波及范围**：
  - `specs/im/web-chat-ux.md`：核实 `MODIFIED` `Web IM 聊天输入框支持把剪贴板图片加入待发附件`（L78-L104）精确锚定 canonical `docs/specs/im/web-chat-ux.md:531`，完整保留 4 条 Scenario 且消除了对非图片文件粘贴的矛盾；`ADDED` 正确收窄为 `Web IM 全聊天区支持文件拖放`（L107-L113）并涵盖只读拦截防导航；`MODIFIED` `Web IM slash 面板发现并填写会话控制命令` 与 `ADDED` 侧栏/回底条款与 `design.md` 一致。
  - `spec.md` & `specs/im/ios-client.md` & `design.md`：四份文档对双端 Slash「名称前缀 > 名称子串（不因说明文案误命中，保护 `slash-picker.test.tsx:21-38`）」、置顶个人助手入口、以及底部双胶囊避让口径完全一致，无内部冲突。
  - `design.md`：核实 `R1-C2`~`R1-C5`、`R1-W1`~`R1-W4` 及 `R1-R1`~`R1-R2` 在现状分析、架构总览、关键决策、接口与数据流、五端对齐矩阵、审查安排、风险、Runbook 与 M1/M2 退出标准中均已闭合。
  - 治理校验：`./scripts/docs-check` 通过（254 maintained Markdown sources, 77 required routes）；`python3 scripts/check_platform_parity.py --base-ref origin/develop --head-ref HEAD` 通过。
- **未受影响项（`retained_from: Round 1`）**：
  - 架构红线（无 DSH import、无 `packages/product-contracts` / 后端 schema 变更）、`DISTILL_ENTRY_ENABLED = false` 保护、五端对齐矩阵平台声明、不新建独立 HTML 原型与无 Agent Context / 一次性部署迁移判断、以及 Gate 4 审查编组与 Web 关键旅程录屏计划，均未偏离且沿用 Round 1 证据。

---

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | 改为 `MODIFIED` 既有粘贴 Requirement，收窄 `ADDED` 为全聊天区拖放 | `specs/im/web-chat-ux.md` L78-L113 精确匹配 canonical 标题并保留全部 4 条 Scenario，消除矛盾；`docs-check` 通过 | **closed** |
| `R1-C2` | iOS `ChatText.completion` 传入 `participants` 支持多词 Agent、`skillMode`/`hasLeadingMention`/`leadingAgentID`、防重复 `@agentID`、双端统一名称前缀>子串、明确 `[start, selection.location)` 并更新既有测试 | `design.md` L25-L26, L34, L80-L87, L147-L153, L187, L214 及 `spec.md` L18, L63-L64、`specs/im/ios-client.md` L26 全部闭合一致 | **closed** |
| `R1-C3` | 拍板 Desktop 保留 `sessionStorage` 契约、普通 Web 仅 `userId !== null` 写 `localStorage`（永不落盘 `anon`）；`providers.tsx` 仅 `signed_out`/切号清理，引导期 `unknown` 绝不误清 | `design.md` L35, L94-L100, L139-L142, L186, L215 逻辑自洽且完整覆盖 `providers.tsx` 与 `auth-store.ts` 清理点 | **closed** |
| `R1-C4` | 放弃依赖陈旧缓存，明确主消息 `limit=1&view=summary` + `unread-threads` → `threads/:root_id?limit=1`（并发 ≤ 4、容错）→ `POST /read`；iOS 抽离无 `selectedID == id` 守卫的 `submitReadBoundary` | `design.md` L27, L31, L114-L119, L154-L156, L188, L215 完整闭合主未读与话题未读清零路径 | **closed** |
| `R1-C5` | 主区 `AttachmentDropzone` 改挂平级 `.chat-pane-main`，移出 `ChatComposer` 内旧 Dropzone，补全计数重置与 `disabled` 态防导航（含 `R1-R1`） | `design.md` L21, L89-L92, L185, L214 与 `specs/im/web-chat-ux.md` L109-L113 均已修正 | **closed** |
| `R1-W1` | 纳入 Web `PersonalAgentEntry`、`useComposerDraftPreviews` 过滤 `thread/` 与 `trim()`；iOS `preview(_:)` 保持纯文本，另设独立 `draftPreview(_:)` 与强调色视图接入 `personalRow`/`conversationRow` | `design.md` L22, L27, L101-L103, L143-L144, L156, L215 与 `spec.md` L20、`specs/im/web-chat-ux.md` L123-L124 一致闭环 | **closed** |
| `R1-W2` | `.chat-thread-jump-wrap--below` 与右下角回底胶囊同屏时改左下对齐+右侧避让；`unseenWhileScrolledUp` 排除水合/prepend/本人/系统/`showContext` | `design.md` L23, L120-L123, L215 与 `spec.md` L118、`specs/im/web-chat-ux.md` L127-L130 全部闭合 | **closed** |
| `R1-W3` | Web 右键菜单视口钳制与外部/`Escape`/滚动关闭、精确权限资格（保留 `agent_private`/`agent_project_restricted`/已解散群，隐藏 `is_observer`/`is_member === false`）；iOS `ChatRowActions` 在 `contextMenu` 与 `swipeActions` 提供标已读；`Cmd+K` 仅映射可见联系人切片并钳制索引 | `design.md` L37, L105-L113, L119, L215 与 `specs/im/web-chat-ux.md` L120, L125 完整收口 | **closed** |
| `R1-W4` | 补充 `SlashPickerProps.isMobile` 与 `leadingAgentId`、折叠选区门控、群聊前导单 Agent 收敛专属 `/effort` 及光标后 `draftMentions` 偏移平移 | `design.md` L75-L79, L131-L136, L214 与 `specs/im/web-chat-ux.md` L64 完整收口 | **closed** |
| `R1-R1` / `R1-R2` | 已分别并入只读拖放防导航、Runbook 2+ Agent 群聊说明与 M2 iOS `ChatStore`/`ChatListView` 单测退出标准 | `design.md` L91, L206, L215 已落实 | **closed** |

---

### Issues

无。

---

### Recommendations

- **`R2-R1`**（实施期符号对齐提示，不阻断）：`design.md` 行文中 3 处既有符号的简称在实施时直接对齐仓库真实导出名即可——`desktop-context.ts` 导出为 `isDesktopClient()` / `getDesktopBootContext()`（非 `isDesktopApp()`）、`SlashCommandCandidate` 字段名为 `targetAgentId`（非 `cmd.agentId`）、拉取话题单页直接复用 `chatRelayHttp.thread.request(...)` + `authFetchJson`（非单独的 `getThreadMessages`）。
