# feat-988: 多端聊天输入、拖放粘贴、草稿持久化与侧栏效率打磨 — 技术方案

> 对齐: spec.md v1

## Changelog

- **v2（响应 Gate 2 Round 1 评审 `R1-C1`~`R1-C5`、`R1-W1`~`R1-W4`、`R1-R1`~`R1-R2`）**：
  - 将 `specs/im/web-chat-ux.md` 的剪贴板粘贴升级改为 `MODIFIED` 既有 Requirement `Web IM 聊天输入框支持把剪贴板图片加入待发附件`，并收窄 `ADDED` 拖放 Requirement（`R1-C1`）。
  - 闭合 iOS `ChatText.completion` 多词 Agent 匹配、`skillMode`/`hasLeadingMention`/`leadingAgentID`、防重复 `@agentID` 及既有 `ChatTextTests` 同步改造方案，并统一双端 Slash 为「名称前缀 > 名称子串」（`R1-C2`）。
  - 拍板 Web 仅 `userId !== null` 写 `localStorage`、Desktop 保持既有 `sessionStorage` 热更新键，且清理只在 `sessionMode === "signed_out"` / 切号 / 失权触发，引导期 `unknown` 绝不误清（`R1-C3`）。
  - 闭合双端「标为已读」权威最新消息 ID 获取链（主时间线 `limit=1&view=summary` + `unread-threads` → `threads/:root_id?limit=1` → `POST /read`）及 iOS 无 `selectedID == id` 限制的内部读边界提交辅助（`R1-C4`）。
  - 将 Web 主区 `AttachmentDropzone` 挂点修正为 `.chat-pane-main`（与 `.chat-thread-column` 严格平级互不嵌套），补齐 `disabled` 态防浏览器导航（`R1-C5`、`R1-R1`）。
  - 补齐 Web `PersonalAgentEntry`、`useComposerDraftPreviews` 过滤 `thread/` 与 `trim()`、iOS 独立草稿展示视图、Web 回底胶囊与 `.chat-thread-jump-wrap--below` 避让及计数边界、Web 右键菜单资格/视口钳制/外部关闭、`Cmd+K` 可见联系人切片索引边界、`SlashPicker` `isMobile`/选区折叠/多 Agent `/effort` 收敛/光标后提及偏移，以及 Runbook 与 M2 iOS 单测补充（`R1-W1`~`R1-W4`、`R1-R2`）。

## 现状分析

### 涉及范围

- **Web / Desktop 共享前端（`src/IM/frontend/src/`）**：
  - `features/chat/components/slash-candidates.ts` & `slash-picker.tsx` & `chat-composer.tsx`：升级 Slash 触发支持句首与紧跟 `@Agent ` 后串联、名称前缀优先+子串搜索、群聊前导单 Agent `/effort` 收敛、光标后提及偏移平移、桌面修饰键/IME 229/`isMobile` 换行/空态 `Enter` 防护。
  - `features/chat/attachments/attachment-dropzone.tsx` & `use-attachment-upload.ts` & `components/message-pane.tsx` & `components/thread-column.tsx`：全主聊天区（`.chat-pane-main`）与话题栏（`.chat-thread-column`）严格平级文件拖放（`dragEnterCount` 计数 + 半透明遮罩 + 只读防导航）及剪贴板粘贴常规文件。
  - `features/chat/components/composer-draft-store.ts` & `app/providers.tsx` & `features/auth/auth-store.ts` & `features/chat/components/conversation-sidebar.tsx` & `personal-agent-entry.tsx` & `chat-workspace-page.tsx`：Web `localStorage` 按 `origin + userId` 持久化（Desktop 保持既有 `sessionStorage` 契约，启动 `unknown` 态不误清，登出/切号/失权即清）、侧栏（含置顶 `PersonalAgentEntry`）`[草稿]` 预览、侧栏右键菜单（置顶/静音/标为已读 + 视口钳制 + 外部/`Escape`/滚动关闭）、`Cmd+K` 搜索键盘上下翻选与回车打开。
  - `features/chat/components/message-pane.tsx` & `thread-unread-jump-pill.tsx` & `styles/global.css`：主时间线右下角「回到底部 / N 条新消息」浮动胶囊（与 `.chat-thread-jump-wrap--below` 协调排布不叠压）。
- **iOS 原生端（`src/IM/ios/NanoIM/Features/Chat/`）**：
  - `ChatText.swift`：`completion` 传入 `participants: [ActorRef]`，边界升级为 `(?<![A-Za-z0-9._%+-])[@＠]`、替换范围严格为 `[start, selection.location)` 不吞后文、支持多词 `@<name/id> ` 后串联 `/(skill:)?([^\s/]*)\z` 且携带 `skillMode`/`hasLeadingMention`/`leadingAgentID`；新增共享的 `filterMentionParticipants` 与命令/Skill 名称前缀+子串过滤与插入辅助。
  - `ConversationView.swift` & `ThreadView.swift`：接入 `ChatText` 共享提及筛选（支持真人 `@username` 检索与前缀优先排序）与命令筛选插入（`hasLeadingMention` 不重复前置 `@agentID`，`skillMode` 按 Skill 名称前缀/子串过滤）。
  - `ChatListView.swift` & `ChatStore.swift`：`ChatListView` 保持 `preview(_:)` 纯文本用于搜索，并新增独立草稿展示视图同时接入 `personalRow` 与 `conversationRow`；`ChatStore.markConversationAllRead(_ id:)` 通过无 `selectedID == id` 限制的内部读边界提交辅助清零主未读与全部未读话题，`ChatRowActions` 在有未读时于 `contextMenu` 与 `swipeActions` 提供「标为已读」。

### 既有约束

- **架构红线（`AGENTS.md` / `SPEC.md`）**：不引入 DSH import，不修改 `packages/product-contracts` 或后端 schema，完全复用现有 `PATCH /im/v1/conversations/:id`、`GET /im/v1/conversations/:id/messages?limit=1&view=summary`、`GET /im/v1/conversations/:id/unread-threads`、`GET /im/v1/conversations/:id/threads/:root_id?limit=1`、`POST /im/v1/conversations/:id/read` 与 `/im/v1/uploads` 接口。
- **既有契约保护**：
  - 保留 `DISTILL_ENTRY_ENABLED = false` 隐藏蒸馏入口，不在侧栏右键暴露已关闭的蒸馏菜单。
  - 保持既有 `slash-picker.test.tsx:21-38` 契约：Slash 仅按命令/Skill 名称匹配（前缀优先于子串），不因说明文案命中无关命令（如 `query="work"` 命中 `/workflows` 且不命中描述含 `"Workflow"` 的 `/deep-research`）。
  - 保持既有 `desktop-update-drafts.test.tsx` 契约：Desktop 端继续沿用 `sessionStorage` 的 `desktopScopedKey`（含 `imOrigin` + `contextEpoch` + `userId`），普通 Web 端永不为 `anon`（`userId === null`）落盘 `localStorage`。
  - 保留移动端 `Enter` 换行不选候选、桌面端 `Shift+Enter` 换行、切会话恢复草稿及只读会话禁止写入与拖放。
  - 保持既有侧栏操作权限边界：只读观察会话（`is_observer === true`）与未加入公开群（`is_member === false`）隐藏全部写入操作；历史只读私聊（`agent_private` / `agent_project_restricted`）与已解散群继续保留置顶/静音等个人偏好操作（对齐 `docs/specs/im/web-chat-ux.md:669`）。
  - 保持测试文件简洁并遵守仓内代码规范与 400 行新增测试拆分习惯。

### 可复用能力

- **Web `composer-mentions.ts`（`bugfix-987` 新增）**：已有 `resolveMentionSpans`、`trimDraftWithMentions`、`filterMentionCandidates`，本次 Slash `@Agent /` 串联直接复用已解析的提及区间定位前导 `@Agent ` 并提取前导 Agent 目标，同时在插入命令后复用偏移平移逻辑保护光标后的 `draftMentions`。
- **Web `composer-draft-store.ts` 持久化骨架**：已有 `persistDesktopComposerDrafts` / `hydrateStoreFromSessionStorage` / `clearDesktopComposerDraftStorage` 及 `forgetComposerUser` / `forgetComposerConversation` 清理钩子，扩展普通 Web 端 `localStorage` 通道（仅 `userId !== null`）即可共享同一序列化/反序列化与附件过滤逻辑。
- **Web `chat-workspace-page.tsx` 既有接口**：已有 `updateConversation`（置顶/静音）、`markConversationRead`、`listMessages`、`listUnreadThreads`、`getThreadMessages`，直接复用到侧栏右键菜单与 `PersonalAgentEntry`。
- **iOS `ChatStore` 与 `ChatRowActions` & `LatestMessagesButton`**：iOS 已有 `drafts` 持久层、`ChatRowActions`（置顶/静音）和 `LatestMessagesButton`（回到底部/新消息胶囊），只需补 `[草稿]` 展示与 `markConversationAllRead`。

### 相关历史

- `bugfix-987-web-composer-mention`：刚完成 Web 端 `@提及` 光标触发、区间追踪、真高亮与选择器交互升级；本 unit 将其中核心语义同步到 iOS `@提及` 并横向补齐 Web + iOS 的 Slash、拖放粘贴、草稿、侧栏与回底体验。
- `feat-982-unified-identity-card`：统一了 Web 与 iOS 的 `@` 候选副标题（真人 `@username`、Agent 归属），本 unit 补齐 iOS 按 `@username` 检索。

## 架构总览

本 unit 分为两个串行无写冲突的里程碑（M1 输入与编排、M2 草稿/侧栏/回底），同时推进 Web/Desktop 与 iOS 对齐：

```mermaid
flowchart TB
  subgraph M1["M1 · 双端输入与编排体验"]
    WSlash["Web: slash-candidates.ts + slash-picker.tsx + chat-composer.tsx\n(@Agent / 串联、名称前缀/子串搜索、/effort收敛、键盘/IME/isMobile/空态修复)"]
    WDnd["Web: attachment-dropzone.tsx + use-attachment-upload.ts\n+ message-pane.tsx(.chat-pane-main) + thread-column.tsx\n(平级全区遮罩拖放 + 粘贴常规文件)"]
    IOSInput["iOS: ChatText.swift + ConversationView.swift + ThreadView.swift\n(中文/全角＠触发、不吞后文、@username搜索、多词@Agent /串联)"]
  end

  subgraph M2["M2 · 双端草稿持久、侧栏效率与回底"]
    WDraft["Web: composer-draft-store.ts + providers.tsx + auth-store.ts\n+ conversation-sidebar.tsx + personal-agent-entry.tsx\n(Web localStorage持久 + 侧栏/PA [草稿]前缀)"]
    WNav["Web: conversation-sidebar.tsx + personal-agent-entry.tsx + chat-workspace-page.tsx\n(Cmd+K可见项键盘翻选+回车、右键置顶/静音/权威标已读)"]
    WBottom["Web: message-pane.tsx + thread-unread-jump-pill.tsx + global.css\n(主时间线回到底部/N条新消息胶囊 + 底部双胶囊避让)"]
    IOSNav["iOS: ChatListView.swift + ChatStore.swift\n(列表/PA [草稿]强调前缀 + ChatRowActions权威标为已读)"]
  end
```

## 关键决策

1. **`@Agent /` 串联触发采用「句首 `/` 或紧随前导 `@提及 ` 后的 `/`」，基于折叠光标替换局部区间，双端统一「名称前缀 > 名称子串」过滤**
   - **Web 端**：
     - `matchSlashTrigger(text, cursor, selectionEnd, mentions)` 仅在折叠选区（`selectionEnd === undefined || selectionEnd === cursor`）下触发；检查光标前文本：若以 `^/(skill:)?([^\s/]*)$` 匹配（`start = 0`），或光标前由一个或多个已解析提及加空白组成后紧跟 `/(skill:)?([^\s/]*)$`（如 `@Plan Two /sk`），返回 `{ start, end, skillMode, prefix, hasLeadingMention, leadingAgentId }`（当所有前导提及唯一指向同一个 Agent 参与者时填充 `leadingAgentId`）。
     - `filterSlashCandidates(skills, commands, query, skillMode, isGroup, t, leadingAgentId)` 按命令/Skill 名称匹配，排序为：**名称前缀 > 名称子串**（绝不匹配 `description`，保持 `slash-picker.test.tsx:21-38` 既有契约）；当群聊中 `leadingAgentId` 存在时，对 Agent 专属动态命令（如带 `agentId` 的 `/effort`）仅保留 `cmd.agentId === leadingAgentId` 的项，避免 `@Coder /eff` 误选 `@Planner`；若无单一前导 Agent 但已有 `hasLeadingMention` 且用户显式选中某个 Agent 专属 `/effort`，则替换为该目标 Agent 的 `@Target /effort ` 保证语义正确。
     - `handleSlashSelect` 仅替换 `[match.start, match.end)`，完整保留前段 `@Agent ` 及其 `draftMentions`，并将所有 `span.start >= match.end` 的后续 `draftMentions` 平移 `inserted.length - (match.end - match.start)`。
     - `SlashPickerProps` 显式新增 `isMobile?: boolean`（与 `MentionPicker` 对齐）；桌面快捷键统一要求 `!isMobile && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !e.nativeEvent.isComposing && e.keyCode !== 229`；`ChatComposer` 拆离 `slashOpen` 与 `hasSelectableSlash`（`candidates.length > 0`），空匹配态桌面按 `Enter` 直接走常规发送不卡死。
   - **iOS 端**：
     - `ChatText.completion(_ text: String, selection: NSRange, mentions: Bool, participants: [ActorRef] = []) -> Completion?`：
       - `@` 触发匹配 `(?<![A-Za-z0-9._%+-])[@＠]([^@＠\s]*)\z`；
       - `/` 触发匹配句首 `^/(skill:)?([^\s/]*)\z` 或行首一个或多个合法 `@<name/id>`（结合 `participants` 识别含空格的多词显示名如 `@Plan Two `、`@Personal Assistant `、`@Nano Growth `，无 `participants` 时退回 `@[^\s@]+`）加空白后紧跟 `/(skill:)?([^\s/]*)\z`；
       - `Completion` 携带 `skillMode: Bool`、`hasLeadingMention: Bool` 与 `leadingAgentID: String?`，且 `range` 严格为 `NSRange(location: start, length: selection.location - start)`（与 Web 一致，绝不往后吞正文；同步更新既有 `ChatTextTests.testMentionSelectionAtCaretPreservesEmojiPrefixAndFollowingText`）。
     - 在 `ChatText` 上抽离共享的 `filterMentionParticipants(...)`（前缀 > 子串 > `@username` > `id`，排除本人与已删除成员）与命令/Skill 过滤及插入辅助，供 `ConversationView` 与 `ThreadView` 共用：
       - `skillMode == true` 时仅展示 Skill 并按 `skill.name` 前缀 > 子串过滤，插入 `/skill:<name>`；
       - `hasLeadingMention == true` 时，群聊不再重复前置 `@agentID`（插入 `/<name>`），且当 `leadingAgentID != nil` 时将 Agent 专属命令收敛到该前导 Agent。

2. **全聊天区文件拖放挂在严格平级的 `.chat-pane-main` 与 `.chat-thread-column`，配 `dragEnterCount` 与只读防导航；剪贴板粘贴升级为所有允许文件**
   - **DOM 挂点与防嵌套**：`<ThreadColumn>` 位于 `<section className="chat-pane">` 内、与 `<div className="chat-pane-main">` 平级。主聊天区 `AttachmentDropzone` 必须包裹 **`.chat-pane-main`**，话题栏 `AttachmentDropzone` 包裹 **`.chat-thread-column`**，两者互不嵌套，彻底消除冒泡双遮罩或计数泄漏。同时移除 `ChatComposer` 内部旧的 `AttachmentDropzone` 包装，防止双触发重复上传。
   - **稳定性与边界**：`AttachmentDropzone` 仅响应 `dataTransfer.types` 包含 `"Files"` 的拖拽（忽略页内文字/链接拖拽），内部用 `dragCounterRef` 计数（`dragenter` +1、`dragleave` -1 到 0 关闭、`drop` 归零），并在 `disabled` 切换、会话/话题 scope 变更、以及 `window` `dragend`/`drop` 时强制归零；拖动进入时展示不拦截指针事件（`pointer-events: none`）的半透明遮罩提示「松开以上传到当前会话 / 当前话题」。当 `disabled`（只读会话）时，遇到 `Files` 拖拽仍执行 `e.preventDefault()` 并设置 `e.dataTransfer.dropEffect = "none"`（不展示遮罩、不调用 `onAdd`），避免误拖文件导致浏览器整页跳离应用。
   - **粘贴**：`pasteComposerFiles` 收集剪贴板中所有 `item.kind === "file"`（兼容 `clipboard.files` 去重 fallback），不再限于 `image/*`，保留无文件纯文本的浏览器原生粘贴行为。

3. **Web 草稿持久化仅对已登录账号写 `localStorage`（Desktop 保持 `sessionStorage` 契约），启动 `unknown` 态永不误清，侧栏与置顶 PA 共享 `[草稿]` 展示**
   - **存储分流与键隔离（单一明确方案）**：
     - **Desktop 端（`isDesktopApp()`）**：保持既有 `sessionStorage` 热更新持久化键（由 `desktopScopedKey` 携带 `imOrigin` + `contextEpoch` + `userId`，完整保持 `desktop-update-drafts.test.tsx` 契约）。
     - **普通 Web 端（`!isDesktopApp()`）**：仅当 `userId !== null` 时持久化到 `localStorage`，键为 `crewden:composer-drafts::${window.location.origin}::${userId}`（`userId === null` / `anon` 永不落盘 `localStorage`）。仅序列化非空 `draft`、`draftMentions`、`replyTo` 与已就绪 `pending` 附件，过滤进行中的临时 `uploads`。
   - **安全清理时机（杜绝刷新误清）**：
     - `providers.tsx` 的 `useAuthStore.subscribe` 仅在 `state.sessionMode === "signed_out"`（显式登出/凭据失效）或 `previousUserId !== null && previousUserId !== nextUserId`（切号）时清理对应持久草稿，**`state.sessionMode === "unknown"` 启动引导期或短暂 `hydrationError` 时绝不清空 `localStorage`**。
     - `auth-store.ts` 的 `clear()`（在 `!options?.preservePersistence` 时）、`forgetComposerUser(userId)`、`forgetComposerConversation(store, conversationId)` 及测试辅助 `resetComposerStores()` 同步清理 Web `localStorage` 与 Desktop `sessionStorage` 对应数据，确保登出/切号/失权零残留。
   - **双端 `[草稿]` 列表提示（含置顶 PA）**：
     - Web：`composer-draft-store.ts` 新增 `useComposerDraftPreviews(store)`，仅收集主会话 scope（显式排除 `thread/` 前缀的话题草稿键），对正文做 `trim()` 判定；非空正文调用 `mentionPlainText` 渲染为纯净摘要，若正文为空但存在待发 `pending` 附件则回退 `[图片]` / `[文件]`。同时接入 `ConversationSidebar` 与置顶 **`PersonalAgentEntry`**（仅在非当前活跃会话时展示 `<span className="chat-sidebar-draft-tag">[草稿]</span>` + 摘要）。
     - iOS：`ChatListView.preview(_ chat:)` 保持返回纯 `String?` 供搜索过滤使用（不污染搜索语料）；新增独立的 `draftPreview(_ chat: Conversation) -> String?`（对 `store.drafts[chat.id]` 做 `trim`，若无文字但有待发草稿附件则回退 `L("[图片]", "[Image]")` / `L("[文件]", "[File]")`）及带强调色 `[草稿]` 前缀的展示辅助视图，同时接入 `personalRow` 与 `conversationRow`。

4. **`Cmd+K` 全局搜索采用单一可见扁平候选数组实现键盘翻选与回车直达**
   - 搜索态下将当前实际渲染出的候选（会话结果 → **当前已渲染的联系人切片**［默认最多 5 条，点击展开更多后为全量］→ 历史消息结果）映射为有序数组 `searchItems`（每项带稳定 `key`、`kind` 与 `activate()`）。
   - `activeSearchIndex` 在搜索词或筛选 tab 变化时重置为 `0`；当异步历史消息结果到达或列表长度变化时，保留当前选中索引并在越界时安全钳制到 `[0, length - 1]`（空列表为 `-1`）。
   - 支持 `ArrowDown`/`ArrowUp` 循环移动并对目标元素调用 `scrollIntoView({ block: "nearest" })`，按纯 `Enter`（`!e.nativeEvent.isComposing && e.keyCode !== 229 && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey`）执行高亮项 `activate()`，保留 `Escape` 退出搜索。

5. **双端侧栏快捷操作（含权威「标为已读」）与 Web 主时间线回到底部胶囊（底部双胶囊防叠压）**
   - **Web 侧栏右键菜单（覆盖普通会话与 `PersonalAgentEntry`）**：
     - 资格对齐既有契约：只读观察会话（`is_observer === true`）与未加入公开群（`is_member === false`）不弹出写入型右键菜单；历史只读私聊（`agent_private` / `agent_project_restricted`）与已解散群继续保留置顶/静音等个人偏好操作；`PersonalAgentEntry` 固定置顶，右键提供静音/取消静音与（有未读时）标为已读，不显示置顶/取消置顶。`DISTILL_ENTRY_ENABLED = false` 时绝不展示「蒸馏为 Skill」。
     - 定位与关闭：按菜单尺寸与视口宽高钳制 `left`/`top`（留安全边距），避免列表底部右键被裁切；监听全局 `pointerdown`/`mousedown`（菜单外点击）、`Escape` 键以及侧栏 `scroll` 事件自动关闭。
   - **双端权威「标为已读」链路（不盲信陈旧本地缓存）**：
     - Web 与 iOS 采用同一可靠策略：
       1. 若主未读 > 0（`main_unread_count > 0`，或 `main_unread_count == null && unread_count > 0`），请求 `GET /im/v1/conversations/:id/messages?limit=1&view=summary`，过滤 `item.type === "message"`（跳过 `agent_config_changed` 分界线并排除 `:relay:` 合成 ID）拿到权威最新主消息 ID 后调用 `POST /im/v1/conversations/:id/read`。
       2. 若 `(unread_thread_count ?? 0) > 0`，先请求 `GET /im/v1/conversations/:id/unread-threads`，再对每个 `root_message_id` 请求 `GET /im/v1/conversations/:id/threads/:root_id?limit=1`（按有界并发 ≤ 4 且单条失败容错）取末条回复 `message.id` 后调用 `POST /im/v1/conversations/:id/read`。
       3. 完成后刷新会话列表与该会话未读话题状态。
     - iOS `ChatStore.markConversationAllRead(_ id: String) async` 抽离无 `guard selectedID == id` 限制的内部读边界提交辅助 `submitReadBoundary(conversationID:messageID:request:)`（保留 `readRequest()` / `isCurrent(request)` 账号代际校验、写回本地库并刷新 `conversations` 与 `unreadThreads[id]`）；`ChatRowActions` 在有未读时于 `contextMenu` 与 `swipeActions(edge: .trailing)` 均提供「标为已读」动作（与现有置顶/静音一致，且同步生效于 `personalRow` 与 `conversationRow`）。
   - **Web 主消息流回到底部胶囊与 `.chat-thread-jump-wrap--below` 协同**：
     - `MessagePane` 维护 `isScrolledUp`（离底超过 `200px` 显示）与 `unseenWhileScrolledUp`。
     - `unseenWhileScrolledUp` **严格仅统计离底后在底部新到达的他人/Agent 普通消息**：显式排除初始水合、向上分页 prepend 旧历史、本人发送的消息（`sender_id === currentUserId`）、`system_notice` / 分界线项，以及 `showContext`（搜索跳转历史上下文）模式加载的旧片段。在 `showContext` 状态下点击回到底部胶囊会退出历史上下文跳转并回到最新底部。
     - **防叠压排布**：当主时间线同时需要展示 `.chat-thread-jump-wrap--below`（下方未读话题提示）与右下角「↓ 回到底部 / N 条新消息」胶囊时，将 `.chat-thread-jump-wrap--below` 改为左下对齐并预留右侧安全空间（参照 iOS `ConversationView.swift:303-321` 的 `.bottomLeading` + 右侧让位设计），确保在 `390×844` 手机端及桌面分栏（同时开话题栏/任务栏）下两颗胶囊绝不重叠遮挡。

6. **不制作独立 HTML 原型，无 Agent Context 与部署迁移影响**
   - 理由：所有 UI 增量均复用既有组件与视觉体系（遮罩、右键菜单、`[草稿]` 文本标签、胶囊按钮与现有 `ThreadUnreadJumpPill` / `MentionPicker` 风格一致），无新增复杂页面或信息架构变更；不改变后端工具、Prompt 或模型可见上下文，无一次性部署迁移。

## 接口与数据流

### Web 关键接口变更
- `slash-candidates.ts`：
  - `SlashMatch`：`{ start: number; end: number; skillMode: boolean; prefix: string; hasLeadingMention: boolean; leadingAgentId: string | null }`。
  - `matchSlashTrigger(text: string, cursor?: number, selectionEnd?: number, mentions?: readonly DraftMention[]): SlashMatch | null`
  - `filterSlashCandidates(skills, commands, query, skillMode, isGroup, t, leadingAgentId?): SlashCandidate[]`（名称前缀 > 名称子串；群聊存在 `leadingAgentId` 时收敛 Agent 专属动态命令；供 `ChatComposer` 与 `SlashPicker` 共用）。
- `slash-picker.tsx`：
  - `SlashPickerProps` 新增 `isMobile?: boolean`、`leadingAgentId?: string | null`。
- `use-attachment-upload.ts`：
  - 新增 `pasteComposerFiles(event, addFiles)`（保留 `pasteComposerImages` 作为别名导出）。
- `composer-draft-store.ts` & `providers.tsx` & `auth-store.ts`：
  - 普通 Web（`!isDesktopApp() && userId !== null`）读写 `localStorage` 键 `crewden:composer-drafts::${window.location.origin}::${userId}`；Desktop 保持既有 `sessionStorage` 键。
  - 新增 `useComposerDraftPreviews(store)`（过滤 `thread/` 键、`trim()` 判空、纯附件回退 `[图片]`/`[文件]`）。
  - `providers.tsx` 仅在 `state.sessionMode === "signed_out"` 时执行无用户态清理；`auth-store.ts` `clear()` 联动清理。
- `conversation-sidebar.tsx` & `personal-agent-entry.tsx`：
  - 新增可选 props：`draftPreviews?: ReadonlyMap<string, string>`、`onTogglePin?(conversation: Conversation): void`（仅普通会话）、`onToggleMute?(conversation: Conversation): void`、`onMarkRead?(conversation: Conversation): void`；`PersonalAgentEntry` 同步支持 `draftPreview?: string`、`onToggleMute?`、`onMarkRead?`。

### iOS 关键接口变更
- `ChatText.swift`：
  - `completion(_ text: String, selection: NSRange, mentions: Bool, participants: [ActorRef] = []) -> Completion?`：
    - `Completion` 含 `kind`、`range`（`[start, selection.location)`）、`query`、`skillMode`、`hasLeadingMention`、`leadingAgentID`；
    - `@` 匹配 `(?<![A-Za-z0-9._%+-])[@＠]([^@＠\s]*)\z`；
    - `/` 支持句首或一个或多个前导 `@<name/id> `（含多词 Agent 名）后的 `/(skill:)?([^\s/]*)\z`。
  - 新增 `filterMentionParticipants(_ participants: [ActorRef], selfID: String, query: String, usernameFor: (ActorRef) -> String?) -> [ActorRef]`（前缀 > 子串 > `@username` > `id`）。
  - 新增共享命令/Skill 过滤与插入辅助（名称前缀 > 名称子串；`skillMode` 仅 Skill；`hasLeadingMention` 防重复 `@agentID` 并按 `leadingAgentID` 收敛专属命令），由 `ConversationView` 与 `ThreadView` 共用。
- `ChatStore.swift` & `ChatListView.swift`：
  - 新增 `markConversationAllRead(_ id: String) async` 与内部无 `selectedID == id` 限制的 `submitReadBoundary(...)`（拉取 `messages?limit=1&view=summary` + `unread-threads` → `threads/:root_id?limit=1` → `POST /read`，保留代际校验并刷新本地库与列表状态）。
  - `ChatListView` 新增独立 `draftPreview(_ chat: Conversation) -> String?`（与纯文本 `preview(_:)` 解耦，避免污染搜索）与强调色 `[草稿]` 展示视图同时接入 `personalRow` 与 `conversationRow`；`ChatRowActions` 在 `contextMenu` 与 `swipeActions` 补充「标为已读」。

## 五端对齐矩阵

| 平台 | 处置方式 | 影响与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 改造 `src/IM/frontend/src/` 全部 5 组 Web 交互（Slash `@Agent /` 与名称前缀/子串/键盘/IME/`isMobile`/空态、平级 `.chat-pane-main`/`.chat-thread-column` 文件拖放遮罩与常规文件粘贴、Web `localStorage` 草稿持久化与侧栏/PA `[草稿]`、`Cmd+K` 可见项键盘翻选与回车、侧栏/PA 右键置顶/静音/权威标已读与主时间线回到底部胶囊防叠压）；通过全量 Vitest、生产构建及隔离 `--profile daily` 活栈 Chromium 桌面+移动实测与录屏验证 |
| `Desktop (macOS)` | `shared` | 桌面主窗口 WebView 复用 `src/IM/frontend` 构建产物，不改原生 Tauri/宿主代码，并完整保留 `sessionStorage` 热更新草稿与 `desktop-update-drafts.test.tsx` 契约；由 Web 构建、测试与桌面视口浏览器实测覆盖 |
| `Desktop (Windows)` | `shared` | 同上，复用 `src/IM/frontend` 构建产物，不改 Windows 原生宿主代码；由 Web 构建、测试与桌面视口浏览器实测覆盖 |
| `iOS` | `native-sync` | 同步改造 `src/IM/ios/NanoIM/Features/Chat/`：`ChatText.swift`（中文/全角 `＠` 边界、严格 `[start, selection.location)` 不吞后文、多词 `@Agent /` 串联与 `skillMode`/`hasLeadingMention`）、`ConversationView.swift` & `ThreadView.swift`（`@username` 检索排序与共享命令/Skill 过滤插入）、`ChatListView.swift` & `ChatStore.swift`（列表与 PA `[草稿]` 强调前缀、`ChatRowActions` 权威「标为已读」）；通过 `./src/IM/ios/scripts/build.sh unit-test`（覆盖更新后的 `ChatTextTests` 与新增 `ChatStore`/`ChatListView` 单测）验证；触屏无桌面文件拖放与 `Cmd+K` 键盘搜索属平台固有差异 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 不改动 `apps/node/`、节点 RPC、执行运行时或后端协议 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 组 1 · 双端代码与契约审查 | Web/Desktop 与 iOS 改动是否完整兑现 `spec.md` 与 `design.md`、无回归破坏（含 `DISTILL_ENTRY_ENABLED=false` 保持隐藏、草稿登出/失权隔离与启动 `unknown` 不误清、移动端换行保留、平级主/话题拖放不重复上传、权威标已读清零主/话题未读）、Web 与 iOS 单测充分、delta-spec 与 canonical spec 准确对齐 | `change-code-review`（Gate 4） | 审查最终 diff、`npm --prefix src/IM/frontend test`、`npm --prefix src/IM/frontend run build`、`./src/IM/ios/scripts/build.sh unit-test`、`./scripts/docs-check`、`check_platform_parity.py` 及双份 delta-spec 校对 |
| 组 2 · Web 真实浏览器体验与旅程审查 | 在隔离 `--profile daily` 活栈的真实 Chromium（1440×900 桌面 + 390×844 移动）中：`@Agent /` 串联与 Slash 名称子串/键盘/空态、主聊天区与话题栏整面文件拖放遮罩与常规文件粘贴、Web 刷新恢复草稿与侧栏/PA `[草稿]`、`Cmd+K` 方向键+回车跳转、侧栏/PA 右键置顶/静音/权威标已读、以及主消息流回到底部/N 条新消息胶囊（含与底部未读话题胶囊同屏无叠压）是否自然协调、无闪烁错位或阻断 | `frontend-experience-review` + `product-journey-review`（Gate 4，合并同组共享隔离 worktree 活栈） | 共享运行中的 worktree 隔离 IM（`./scripts/e2e-up.sh --profile daily`）与真实 Chromium 实测、截屏肉眼核验与录屏复核 |

**关键旅程录屏**: 在最终受审版本使用隔离 Web 现场，以 Playwright 录制 1 条 Web 桌面（1440×900）关键交互短录屏（串联展示 `@Agent /` 补全、全聊天区拖入文件遮罩、刷新恢复草稿与侧栏 `[草稿]`、`Cmd+K` 方向键+回车切换、侧栏右键置顶/静音/标为已读与上翻消息流回到底部胶囊），保存到 `~/.cache/nano-evidence/journeys/feat-988-multiplatform-chat-ux-polish/`，自看关键帧并在最终回复交付给 owner（不写入 PR）。iOS 本次不涉及复杂新页面布局或手势改版，以 `build.sh unit-test` 全量原生单测验证逻辑与视图数据绑定。

## 契约层增量 (delta-spec)

- **IM Web Chat UX**：`docs/specs/im/web-chat-ux.md` — 增量见 `docs/changes/feat-988-multiplatform-chat-ux-polish/specs/im/web-chat-ux.md`（`MODIFIED` `Web IM 未发送输入按会话隔离`、`MODIFIED` `Web IM slash 面板发现并填写会话控制命令`、`MODIFIED` `Web IM 聊天输入框支持把剪贴板图片加入待发附件`［升级为支持剪贴板图片与常规允许文件，并保留既有预览/顺序/文本剥离/失败恢复条款］、`ADDED` `Web IM 全聊天区支持文件拖放`、`ADDED` `Web IM 侧栏支持 Cmd+K 键盘翻选、右键快捷操作与主消息流回到底部胶囊`）。
- **IM iOS Client**：`docs/specs/im/ios-client.md` — 增量见 `docs/changes/feat-988-multiplatform-chat-ux-polish/specs/im/ios-client.md`（`MODIFIED` `iOS 独立客户端保持 IM 业务与权限契约` 中 `聊天输入和身份延续 Web 体验`、`MODIFIED` `本地聊天内容先于网络呈现并可离线阅读`）。
- **IM Conversations & Messages / Desktop Client / Node**：`no spec delta`（沿用既有后端接口，Desktop 通过 WebView 共享 Web 能力，Node 无变更）。

## 风险与回退

- **风险 1（拖放嵌套导致双遮罩、计数泄漏或重复上传）**：主区 `AttachmentDropzone` 挂在 `.chat-pane-main`（严格平级于 `.chat-thread-column`，绝不包 `.chat-pane`），同时移除 `ChatComposer` 内部旧 `AttachmentDropzone`，并在 `disabled`/scope 切换/`window` `dragend`/`drop` 强制归零计数。
- **风险 2（`localStorage` 持久化旧草稿与既有测试/启动水合冲突）**：`providers.tsx` 仅在 `sessionMode === "signed_out"` 时清空无用户态草稿（引导期 `unknown` 不误清）；`resetComposerStores()` 同步清空 `localStorage` 与 `sessionStorage` 键，保持所有单测隔离；Desktop 保持既有 `sessionStorage` 契约不击穿 `desktop-update-drafts.test.tsx`。
- **风险 3（iOS `ChatText.completion` 严格 `[start, selection.location)` 变更既有单测预期）**：既有 `ChatTextTests.testMentionSelectionAtCaretPreservesEmojiPrefixAndFollowingText`（`"👋 @planner tail"` 光标在 `"👋 @pl"`）原依赖向后吞词。本次明确拍板双端统一 `[start, selection.location)` 语义，在 M1 中同步更新该用例以验证光标前插/词尾补全不吞后文，并新增 `"@帮我看看"` / `"你好@帮我看看"` 回归测试。
- **风险 4（非活跃会话标为已读未清零全部未读）**：放弃读取可能陈旧的本地消息缓存，统一从服务端拉取 `messages?limit=1&view=summary` 与 `unread-threads` → `threads/:root_id?limit=1`（有界并发、单条容错），彻底消除陈旧水位与遗漏话题未读。
- **回退方案**：纯客户端增量，无后端数据迁移或协议变更；异常时直接回退本 PR 即可。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离本地 IM + Web 前端（worktree） | `./scripts/e2e-down.sh` | `npm --prefix src/IM/frontend run build && ./scripts/e2e-up.sh --profile daily` | `source .e2e-ports.env && curl -fsS "$IM_URL/health"` |

**Review 驱动方式**:
1. 窄验证与构建：
   - Web：`npm --prefix src/IM/frontend test`、`npm --prefix src/IM/frontend run build`
   - iOS：`./src/IM/ios/scripts/build.sh unit-test`
   - 治理：`./scripts/docs-check`、`python3 scripts/check_platform_parity.py --base-ref origin/develop --head-ref HEAD`
2. 真实浏览器验收：登录上述隔离 IM（`.e2e-ports.env` 中的 `IM_URL`，`nano` / `nano1234`），先确认或新建一个含 2+ Agent 的群聊（供验证 `@Agent /` 串联、多 Agent `/effort` 收敛与未读话题标已读），在桌面 `1440×900` 与移动 `390×844` 视口逐项验证 `@Agent /` 串联、全聊天区/话题栏平级拖放与常规文件粘贴、刷新保留草稿与侧栏/PA `[草稿]`、`Cmd+K` 键盘翻选回车、侧栏/PA 右键置顶/静音/权威标已读与主消息流回到底部胶囊（含底部双胶囊不叠压）。

**验收前置**: 无仓库外外部账号或收费凭据依赖；iOS 单测依赖本机 Xcode Swift 工具链（本机已就绪）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 双端输入栏（iOS `@提及` 补齐、双端 `SlashPicker` + `@Agent /` 串联、Web 平级全区文件拖放与常规文件粘贴） | 无 | A | Web：`slash-candidates.ts`、`slash-picker.tsx`、`chat-composer.tsx`、`attachment-dropzone.tsx`、`use-attachment-upload.ts`、`message-pane.tsx`、`thread-column.tsx`、`global.css` 及对应测试；iOS：`ChatText.swift`、`ConversationView.swift`、`ThreadView.swift`、`ChatTextTests.swift` | **[reviewer]** 1. iOS 群聊中文/标点后 `@`/`＠` 触发、邮箱不误触、严格 `[start, selection.location)` 替换不吞后文（同步更新 `ChatTextTests.testMentionSelectionAtCaretPreservesEmojiPrefixAndFollowingText` 并补回归）、`@username` 可搜且前缀优先。 2. Web 与 iOS 支持多词 `@Agent ` 后敲 `/` 触发 Slash 面板（含 `/skill:` 模式），按名称前缀优先+子串过滤，群聊前导单 Agent 收敛专属命令且选中不重复前置 `@Agent`、平移光标后提及偏移；Web 端 `isMobile`、`Shift+Enter`/`Shift+Tab`/IME 229 与空态 `Enter` 均无卡死误选。 3. Web `.chat-pane-main` 与 `.chat-thread-column` 严格平级拖入文件显示稳定遮罩、不闪烁、不重复上传、只读区拒绝并防浏览器导航；剪贴板可粘贴常规文件与图片。 **[worker]** Web 定向 Vitest 全绿、iOS `./src/IM/ios/scripts/build.sh unit-test` 全绿、`npm --prefix src/IM/frontend run build` 通过。 |
| M2 | 双端草稿持久化与 `[草稿]` 提示（含 PA）、Web `Cmd+K` 键盘导航、双端侧栏权威快捷操作与 Web 回到底部胶囊 | M1 | A | Web：`composer-draft-store.ts`、`providers.tsx`、`auth-store.ts`、`conversation-sidebar.tsx`、`personal-agent-entry.tsx`、`chat-workspace-page.tsx`、`message-pane.tsx`、`thread-unread-jump-pill.tsx`、`global.css` 及对应测试；iOS：`ChatListView.swift`、`ChatStore.swift` 及对应 `ChatStore`/`ChatListView` 单测 | **[reviewer]** 1. Web 普通浏览器仅对已登录账号写 `localStorage`（Desktop 保持 `sessionStorage` 契约，启动 `unknown` 态不误清），刷新保留草稿/提及/引用/已就绪附件且登出/切号/失权清空；Web（含 `PersonalAgentEntry`）与 iOS（含 `personalRow`）列表非当前草稿会话显示强调色 `[草稿]` 前缀且不污染搜索。 2. Web `Cmd+K` 搜索仅对当前可见结果（含折叠联系人切片）支持 `↑/↓` 高亮滚动与纯 `Enter` 跳转。 3. Web 侧栏与 PA 右键（视口钳制、外部/`Escape`/滚动关闭、遵守只读/观察/历史私聊权限边界且蒸馏隐藏）及 iOS `ChatRowActions` 支持置顶/静音/权威标为已读（无陈旧缓存，清零主未读与全部未读话题）。 4. Web 主消息流上翻历史时展示右下角「回到底部 / N 条新消息」胶囊（排除水合/prepend/本人/系统消息，与 `.chat-thread-jump-wrap--below` 不叠压），点击回底并清零计数。 **[worker]** Web 全量 Vitest + 构建全绿、iOS `unit-test` 全绿（含 `ChatStore.markConversationAllRead` 在 `selectedID != id` 下清零主+话题未读单测与 `ChatListView` `[草稿]` 单测）、隔离活栈真实浏览器实测并保存关键旅程录屏、`docs-check` 与 `check_platform_parity.py` 全绿。 |
