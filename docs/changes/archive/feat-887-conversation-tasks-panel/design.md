# feat-887: 会话内任务面板（群聊与私聊统一）— 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- **共享契约与代码生成**：
  - `packages/product-contracts/src/im-task-http.ts`：定义 `taskHttp.activity`（`GET /im/v1/conversations/:conversation_id/task-activity`）及 `TaskActivity`、`TaskGraphSummary`（`card`）响应 Schema。
  - `src/IM/ios/NanoIM/Client/GeneratedContracts.swift`、`src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`：由 `scripts/generate-client-contracts.ts` 生成的原生契约校验产物，随 `im-task-http.ts` 同步更新。
- **IM 后端**：
  - `apps/im-server/src/task-graphs.ts`：`TaskGraphService.execute` 中 `action === "activity"` 当前仅查询 `task_node_chat_activity` 表并返回 7 个极简字段（`graph_id`、`node_id`、`scope_id`、`title`、`root_title`、`status`、`updated_at`）；缺少「归属本会话但未带 `conversation_id` 编辑的节点」并集、缺少负责人/等待/描述/父路径/子计数等卡片字段，且未计算服务端口径的 `is_for_me`。同时，`apply` 动作在调用方省略 `conversation_id` 时会将 `node.last_chat_id` 清空为 `null` 且不刷新 `task_node_chat_activity`。
  - `apps/im-server/tests/`：补充会话任务聚合、私聊/PA、跨群活动权限过滤、失权收紧、`is_for_me` 口径、子节点不继承 `root` 字段及 500 节点活跃优先上限单测。
- **Web & Desktop 共享前端 (`src/IM/frontend/src/`)**：
  - `features/chat/chat-workspace-page.tsx`：当前仅 `isGroupKind` 才传入 `onOpenTasks` 和渲染 `GroupTaskPanel`；`showTasks` 为临时本地 state，切会话未持久化且未与 `threadLocator` 做单右栏互斥统筹。
  - `features/chat/components/message-pane.tsx`：顶栏任务按钮未区分展开/收起态（无 `aria-pressed` / 激活态样式）；同时注意 `draftSeed` 为覆盖草稿语义，非追加草稿（追加草稿走 `composerStoreFor` + `editComposerDraft`）。
  - `features/tasks/group-task-panel.tsx`：仅有扁平 `<ul>` 列表且点击条目或新建均整页跳转 `/tasks/...`。本次替换为 `conversation-tasks-panel.tsx`（更新测试引用），新增 `conversation-tasks-prefs.ts` 持久化桌面端按账号隔离的开关与筛选偏好。
  - `features/tasks/task-detail-drawer.tsx`、`features/tasks/task-editor.tsx`、`features/tasks/task-graphs-api.ts`、`features/tasks/task-graphs.css`、`i18n/{zh,en}.json`：支持会话内就地写入透传可写 `conversation_id`、原地弹出详情抽屉（不展示冗余返回链、根节点与子节点统一带 `return_chat` 跳转全景图、即使 `last_chat_id` 历史为空仍支持引用回聊）、就地新建（默认单卡且归属当前会话），以及通过 `composerStoreFor` + `editComposerDraft` 无损追加引用与定位关联话题。
- **原生 iOS (`src/IM/ios/NanoIM/`)**：
  - `Features/Chat/ConversationView.swift`：当前顶栏仅有 `ellipsis` 进入 `ChatInfoView`，缺少所有普通会话的顶栏「任务」快捷按钮及本会话任务 Sheet 挂载。
  - `Features/Chat/ChatInfoView.swift`：群详情二级入口「群任务」当前跳转扁平的 `GroupTasksView`，本次复用不内嵌 `NavigationStack` 的统一 `ConversationTasksView`。
  - `Features/Tasks/TaskModels.swift`、`Features/Tasks/TaskGraphView.swift`、`Features/Tasks/TaskEditorView.swift`（及新增 `ConversationTasksView.swift`）：扩展 `TaskActivity` 模型以消费新字段；为 `TaskNodeView` / `TaskEditorView` 补齐会话内就地写入透传 `conversation_id`、导航栈内隐藏重复「关闭」按钮与 `onOpenGraph` 推入 `TaskGraphView`；构建带「全部 / 与我有关」分段切换、九态行动优先分组与紧凑行的原生视图。

### 既有约束

- **架构边界（`AGENTS.md`）**：IM 与客户端仅依赖 `@nano/product-contracts`，不引入任何跨包相对路径或 DSH/Node 变更。
- **权限与失权安全（`docs/specs/im/task-graphs.md`）**：会话读取资格由 `this.chat(conversation_id, user)` 统一判定；跨群编辑关联任务必须再次核对源会话访问资格，源群收紧或用户退群后不得泄漏标题、数量或内容；退出登录、切号或收到 403/404 时客户端必须立即关闭面板并清除旧账号缓存。
- **普通会话范围一致**：Web 与 iOS 统一按 `!conversation.is_observer && !conversation.external_source` 判定是否开放本会话任务入口（覆盖群聊、PA 私聊、Agent 1 对 1 私聊、真人 1 对 1 私聊、已解散历史群与未加入公开群；排除只读观察会话与外部通道影子会话，与两处既有的话题/头部控件隔离一致）。
- **九种标准状态词与非强制门禁**：统一使用 `待拍板 / 待办 / 推进中 / 等待中 / 待确认 / 已完成 / 已暂缓 / 先存着 / 已关闭`；`proposed` / `backlog` 不触发 Agent 执行，直接分配给 Agent 的节点进入 `doing` 沿用既有唤醒机制。
- **不改变 Agent Context 与随包内置 Skill**：本需求仅改进人类在 IM 会话中查看与操作任务的界面及只读聚合投影，不改变模型可见提示词、工具 schema、记忆或随包 Skill，无 Agent Context 影响。
- **前端体验原则（`docs/product/web-im-principles.md`）**：对话优先、顶栏开关克制无红点/角标、窄屏不将桌面布局等比缩小、提交失败保留未完成草稿。

### 可复用能力

- **后端 `TaskGraphService.projectNodeCard` / `summary` / `this.chat` / `directHumanPeerWithAgent`**：直接复用节点卡片投影、ACL 检查、`direct_counts` 计算与私人/1v1 Agent 私聊判定；新增独立的 `isConversationNodeForMe(...)` 辅助函数（按节点所属 `doc.conversation_id` 判定，避免照搬 `focus.sectionFor` 的 `!hasChildren` 排除与 `in_review` 缺 `assignee` 问题）。
- **实时任务事件通道**：Web 侧 `user-stream-runtime.ts` 已对 `task_graph.changed` 与 `system_notice.kind === "task_graph"` 派发 `im:task-graph-changed` 并驱动 `useTaskActivity` / `useTaskGraph` 自动失效重读；iOS 侧已广播 `.nanoTaskGraphChanged` 通知。**直接复用，不新增实时事件类型**。
- **Web 草稿追加机制（`composerStoreFor` + `editComposerDraft`）**：`task-graphs-page.tsx` 与 `MessagePane`/`ThreadColumn` 共用同一草稿 store；同会话与跨群引用回聊统一**直接复用**该追加机制（绝不使用覆盖式 `draftSeed`）。
- **Web `TaskDetailDrawer` & `TaskEditor`**：均已封装为 Radix `Dialog` 浮层并支持完整九态流转、拍板、编辑、删除、等待健康展示与冲突重读。**复用并做最小化嵌入适配**：① 透传可选 `actionConversationId` 给 `applyTaskOperations` / `applyTaskGraph`；② 支持无 `last_chat_id` 时以 `graph.conversation?.id` 触发 `onDiscuss`；③ 聊天内打开不传 `returnChatId`（免冗余「← 返回聊天」），根节点与子节点统一通过 `onOpenGoal`/`onEnter` 带 `return_chat` 跳转全景图；④ `TaskEditor` 支持 `defaultMode: "none"` 预选当前会话。
- **iOS `TaskDetailLoader` / `TaskNodeView` / `TaskEditorView` / `TaskGraphView` & `ChatStore.prepareTaskReference`**：iOS 已具备原生详情、编辑、纵向全景图、草稿追加与失效 Thread 回退主草稿。**复用并做最小化嵌入适配**：① 透传可选 `actionConversationID`；② `TaskNodeView` 增加 `showsDismissButton: Bool = true`，在 `NavigationStack` push 场景隐藏重复「关闭」按钮；③ `ConversationTasksView` 不自建 `NavigationStack`，由外层 Sheet 包裹、`ChatInfoView` 直接 push 复用，并通过 `onOpenGraph` 在同导航栈 push `TaskGraphView`。
- **Web `GroupTaskPanel` & iOS `GroupTasksView`**：**原地升级替换**为统一的全会话任务面板/视图，消除旧版扁平列表双轨维护。

### 相关历史

- 近期 `feat-874` / `feat-878` 等已完成聊天乐观发送、关联 Thread 软绑定与焦点台九态改造；`docs/changes/archive/` 中的任务焦点台与 `task_cards` 活卡片已将后端 `focus`、实时事件和 Web/iOS 详情抽屉打通，本 unit 在其上补齐「会话内伴随式任务浏览与就地处理」最后一环。

## 架构总览

本设计在**不新增 HTTP 路由、不改底层任务图数据模型、不引入多列拖拽布局系统**的前提下，以「升级单一路径的会话任务聚合投影 + 统一全会话伴随式 UI 壳层 + 复用既有就地详情与编辑器（补齐会话写入上下文与草稿无损追加）」闭合 Web、Desktop 与 iOS 三端体验。

```mermaid
flowchart LR
  subgraph Client["Web / Desktop (shared) & 原生 iOS"]
    Header["全普通会话顶栏任务开关\n(!is_observer && !external_source\n无红点/角标)"]
    Prefs["桌面按账号偏好\n(desktopOpen, filter)\n切会话自动跟随"]
    RightSlot["桌面单右栏槽位\nisTasksRailVisible =\n!isMobile && eligible && !thread && desktopOpen\n(窄屏/iOS: 覆盖页 / Sheet)"]
    Panel["会话任务面板\n全部/与我有关 + 活跃计数\n九态行动优先分组 + 紧凑行"]
    Detail["就地详情抽屉 / Sheet\n写操作透传可写 conversation_id\ncomposerStore 无损追加引用 / 定位话题"]
    Editor["就地新建弹窗\n默认单卡归属当前会话"]
    Panorama["按需跳目标全景图\n/tasks/:graphId (保留返回)"]
  end

  subgraph Server["apps/im-server"]
    API["GET /im/v1/conversations/:id/task-activity\n(向后兼容扩充 + 活跃优先上限)"]
    Union["归属本会话节点 ∪ 跨群编辑活动节点\n+ 源会话 ACL 过滤 + 统一 is_for_me"]
    Stream["既有 task_graph.changed 实时流"]
  end

  Header --> RightSlot
  Prefs --> RightSlot
  RightSlot --> Panel
  Panel --> Detail
  Panel --> Editor
  Detail --> Panorama
  Panel <--> API
  API --> Union
  Stream -.实时失效刷新.-> Panel
  Stream -.实时失效刷新.-> Detail
```

**Before vs After**：
- **Before**：仅群聊有入口（iOS 藏在群信息二级页），面板只展示 7 字段扁平活动列表，点击任务或新建一律跳离聊天，切会话即关。
- **After**：所有普通会话（群聊、PA、Agent 私聊、真人私聊）顶栏一键开关；桌面端伴随式单右栏跨会话跟随并与话题栏互斥；按行动优先级九态分组与「全部 / 与我有关」活跃计数；点击任务原地抽屉/Sheet 拍板与操作（保留最后更新聊天与草稿追加），新建原地完成，复杂长线目标按需一键进全景图。

## 关键决策

### 1. 向后兼容地扩充 `GET /im/v1/conversations/:conversation_id/task-activity`，服务端统一汇总「本会话归属 ∪ 跨群编辑活动」、精确 `is_for_me` 与活跃优先上限
- **结论**：保留现有路径与 7 个既有必选字段，以增量方式扩充每个条目为完整节点卡片投影 + `is_for_me`、`is_cross_chat`、`is_goal_graph`、`child_count`，并实施明确的新旧时间戳合并、源会话 ACL 过滤与活跃优先 500 条上限保护。
- **理由**：
  - 既有 `activity` 仅查 `task_node_chat_activity` 表，会漏掉从全局 `/tasks` 创建或编辑但归属本会话的节点，也缺少负责人、等待说明与 `is_for_me`；而 `focus?conversation_id=` 又不含跨群编辑活动，且带有焦点台专属分页与 `!hasChildren` 父节点隐藏规则。
  - **并集去重与 `updated_at` 规则**：合并 ① `task_graphs WHERE conversation_id = :conversation_id` 下全部节点，与 ② `task_node_chat_activity WHERE conversation_id = :conversation_id AND g.conversation_id != :conversation_id` 且通过 `this.chat(d.conversation_id, user)` 的跨群节点；以 `${graph_id}:${node_id}` 去重。条目的 `updated_at` 统一取 `maxIso(n.updated_at ?? doc.updated_at, activityRow?.updated_at)`，保证全局 `/tasks` 或他群的新修改不会被较早的活动时间戳回退覆盖。
  - **严格节点级字段投影**：输出中的 `proposed_for_user_id`（`n.proposed_for_user_id ?? null`）与 `wait`（`n.wait ?? undefined`）严格取自当前节点 `n`，消除 `summary(d, n)` 从 `root` 扩散到子节点的串染。
  - **活跃优先上限保护**：当单会话聚合条目超过 500 时，先完整保留前 5 类活跃状态（按 `updated_at DESC`），剩余配额再填充后 4 类非活跃/终态（按 `updated_at DESC`），防止大量历史 `done`/`closed` 挤掉活跃任务或扭曲顶部活跃计数。
- **拒绝备选**：① 客户端并行请求 `focus` + `activity` 再前端拼装（双请求、受 `focus` 分页与 `!hasChildren` 过滤干扰且多端易漂移）；② 新增 `/conversation-tasks` 路由（徒增双路径维护）。
- **风险与约束**：旧客户端仅解原 7 字段保持 100% 兼容；需通过 `generate-client-contracts.ts` 同步刷新 iOS 契约校验产物。

### 2. 明确 `isNodeForMe` 逐态判定规则，并保留多节点长线目标全部父子节点
- **结论**：归属本会话的任务图保留所有父子节点（不应用 `focus.sectionFor` 的 `!hasChildren` 隐藏规则）；服务端基于任务**固定归属会话 `doc.conversation_id`**（及其 `space_id`，绝非当前查询会话 `conversation_id`）计算 `is_for_me`：
  - 若 `doc.conversation_id` 属于当前用户私人空间或当前用户与 Agent 的 1 对 1 私聊（`isOwnPrivateOrAgentDirect(doc)`）：所有状态均返回 `is_for_me: true`。
  - 否则（团队群聊、真人 1 对 1 私聊，或跨群关联至团队群的任务）：
    - **多节点根节点**（`n.id === root.id && isGoalGraph`）：对齐 `focus.goalInScope`——`isMe(root.created_by) || isMe(root.assignee) || doc.nodes.some(c => isMe(c.assignee)) || root.proposed_for_user_id === user || root.wait?.asked_user_id === user`。
    - **单卡根节点与子节点**：
      - `proposed`：`n.proposed_for_user_id === user` 或（未指定 `proposed_for_user_id` 且 `isMe(n.assignee) || parentIsMine || isMe(root.created_by) || isMe(root.assignee)`）；
      - `in_review`：`isMe(n.assignee) || isMe(n.created_by) || parentIsMine || isMe(root.assignee)`（补齐分配给本人且由他人创建的待确认节点）；
      - `waiting`：`isMe(n.assignee) || n.wait?.asked_user_id === user || (!n.assignee && isMe(n.created_by))`；
      - `doing` / `todo`：`isMe(n.assignee) || (!n.assignee && isMe(n.created_by))`；
      - `paused` / `backlog`：`isMe(n.assignee) || n.proposed_for_user_id === user || (!n.assignee && isMe(n.created_by))`；
      - `done` / `closed`：`isMe(n.assignee) || n.proposed_for_user_id === user || isMe(n.created_by)`。
- **理由**：会话侧栏不另设「长线目标」独立 Tab，保留父节点并在紧凑行附 `目标 · done/total` 轻进度、子节点附 `所属目标：{root_title}`，用户既能直接编辑/关闭目标本身，又能一眼看清层级；同时按 `doc.conversation_id` 判定 `isOwnPrivateOrAgentDirect` 可避免 PA 私聊里编辑过的公开群他人任务被误标为 `is_for_me: true`。
- **拒绝备选**：直接复用 `focus.sectionFor`（会误藏多节点父节点并漏掉他人创建但分配给本人的 `in_review` 节点）。

### 3. 统一普通会话判定，桌面端清晰分离「持久化偏好 `desktopOpen`」与「实际显示态 `isTasksRailVisible`」
- **结论**：
  - **普通会话资格**：Web 与 iOS 统一使用 `!conversation.is_observer && !conversation.external_source` 控制顶栏任务入口与面板渲染。
  - **桌面端右栏状态机**：
    - 持久化偏好 `desktopOpen: boolean` 与 `filter: "all" | "mine"` 按当前 `userId` 存在 `localStorage`（切号/退登自动切换隔离，绝不串号）。
    - 有效可见态派生为 `isTasksRailVisible = !isMobile && isEligibleConversation && !hasOpenThread && desktopOpen`，顶栏任务按钮绑定 `aria-pressed={isTasksRailVisible}`（激活态复用 `.chat-thread-follow[aria-pressed="true"]` 强调样式，无红点/角标）。
    - **切换规则**：
      1. 打开话题（点消息话题、URL `?thread=` 或在任务详情定位本会话关联话题）仅设置 `hasOpenThread = true`，**不改写 `desktopOpen`**，右侧单栏平滑切换为 `ThreadColumn`；
      2. 在话题打开态点击顶栏任务按钮：调用 `closeThread()` 并将 `desktopOpen` 置为 `true`（一次点击即从话题切回任务栏，绝不因翻转 `desktopOpen` 误关）；
      3. 在非话题态点击顶栏任务按钮：翻转 `desktopOpen`；点任务栏头部 `×`：置 `desktopOpen = false`；
      4. 关闭话题栏（点话题 `×`）：`hasOpenThread` 变 `false`，若用户此前保持 `desktopOpen = true`，右侧平滑恢复本会话任务栏；
      5. 切至另一普通会话（新会话默认无打开话题）：`desktopOpen = true` 延续生效，自动加载新会话任务；切至欢迎页/非普通会话/失权会话时隐藏并清空选中态，不残留旧数据。
  - **窄屏 Web（`< 768px`）与原生 iOS**：不使用 `desktopOpen` 自动覆盖新会话；Web 窄屏用全屏覆盖层（`inset: 0`，避免双顶栏），iOS 用原生 `.sheet`，切会话或收到 403/404 失权/切号时自动关闭。
- **拒绝备选**：将打开话题与 `desktopOpen = false` 耦合（看一眼话题就丢失常开偏好，或从话题点任务按钮反切关闭）；照搬 Raft 多列自由拖拽堆叠系统。

### 4. 会话内就地写入闭环 `conversation_id` 上下文，Web 无损追加草稿，Web/iOS 均修齐全景图与嵌套导航断口
- **结论**：
  - **写入上下文透传**：Web（`applyTaskOperations`、`TaskDetailDrawer`、`TaskEditor`）与 iOS（`TaskNodeView`、`TaskEditorView`）在会话内就地执行 `apply`（拍板、改态、领取、改派、编辑保存）时，当且仅当当前所在会话 `can_write === true` 时透传 `conversation_id: currentConversationId`；服务端据此将 `node.last_chat_id` 记为当前会话并刷新 `task_node_chat_activity`（既避免清空 `last_chat_id`，也不在只读会话触碰 `this.writable(chat, user)` 拒写）。
  - **Web `TaskDetailDrawer` 嵌入与引用回聊**：
    - `ConversationTasksPanel` 传 `returnChatId={undefined}`（消除已身处聊天页时的冗余「← 返回聊天」链接），并将 `onOpenGoal` 与 `onEnter` 均统一路由至 `taskGraphUrl(graph.graph_id, targetScopeId, targetNodeId, currentConversationId)`（保留 `return_chat` 让全景图可返回当前聊天）；同时在多节点根节点详情提供清晰可辨的「打开目标全景图」入口。
    - `TaskDetailDrawer` 底部讨论按钮按 `node.last_chat_id ?? graph.conversation?.id` 判定可用性，只要存在可读目标聊天即触发 `onDiscuss(node)`（不因历史 `last_chat_id === null` 退化为无引用的普通链接）。
    - `onDiscuss` **一律通过 `composerStoreFor(userId)` + `editComposerDraft`** 按 `targetThreadRoot ? threadDraftKey(targetChatId, targetThreadRoot) : targetChatId` 追加引用文本（严禁使用覆盖式 `draftSeed`）：若 `targetChatId === currentConversationId`，有有效 `targetThreadRoot` 时原地调用 `openThread(targetThreadRoot)` 并关闭详情，否则关闭详情并聚焦主输入框；若为跨群另一会话，则追加草稿后 `navigate(taskChatPath(targetChatId, targetThreadRoot))`。
  - **iOS `ConversationTasksView` 导航结构**：
    - `ConversationTasksView` 自身不嵌套 `NavigationStack`：`ConversationView` 在 `.sheet` 外层提供 `NavigationStack` 与关闭按钮，`ChatInfoView` 通过 `NavigationLink` 直接 push 复用，彻底避免嵌套 `NavigationStack`。
    - 为 `TaskNodeView`（经 `TaskDetailLoader` 透传）增加 `showsDismissButton: Bool = true`；在 `ConversationTasksView` 内 push 展示时传 `false`，消除与系统 `< 返回` 重复的「关闭」按钮。
    - 传入 `onOpenGraph`，在同一 `NavigationStack` 内 push `TaskGraphView`（自然支持系统返回与 Sheet 关闭回到聊天）；触发 `onReference` 时关闭 Sheet 并调用 `store.prepareTaskReference(conversationID:text:threadRootID:)` 原地追加草稿并按需定位关联 `threadRoot`。
- **拒绝备选**：在 Web 用 `draftSeed` 传递引用（会覆写用户未发草稿）；在 iOS 另起第二层 `.sheet` 打开全景图或新建只读精简弹窗。

### 5. Milestone 按「M1（契约与后端 + Web/Desktop）」与「M2（原生 iOS）」垂直拆分
- **结论**：拆分为 **M1**（共享契约与代码生成 + IM 后端 + Web/Desktop 共享前端 + 后端/前端单测与 Web 实测）和 **M2**（原生 iOS 消费新契约 + 全普通会话顶栏入口与 Sheet + iOS 编译/测试与模拟器实测），M2 依赖 M1。
- **理由**：Web/Desktop（Node/TS/Vitest/Playwright）与原生 iOS（SwiftUI/Xcode/Simulator）分属独立工具链与源码树，且 M1 本身是完整的端到端 Web/Desktop 垂直交付，并非水平切层；拆分有助于降低单轮上下文与验证切换成本。

## 接口与数据流

### 1. 升级后的会话任务接口契约

- **路径**：`GET /im/v1/conversations/:conversation_id/task-activity`（`taskHttp.activity`，无新增 query 参数）
- **权限**：沿用登录认证 + `this.chat(conversation_id, user)`；无权访问返回 `404 not_found_or_forbidden`（或 `403` 私有/项目限制），前端收到 403/404 时立即收起面板并清除缓存。
- **响应体**：`{ items: TaskConversationActivityItem[] }`（最多 500 条，活跃 5 态优先保留，组内按 `updated_at DESC` 排序）
  - 保留全部旧字段：`graph_id`, `node_id`, `scope_id` (`string | null`), `title`, `root_title`, `status`, `updated_at`
  - 增量字段（与 `TaskGraphSummary` 对齐，且 `proposed_for_user_id` / `wait` 严格取自节点 `n`）：
    - `root_node_id`, `revision`, `mode`, `description`, `result`, `proposed_for_user_id` (`string | null`), `wait`, `wait_health`, `prereq_blocked`, `blocked_by_dag`, `created_by`, `assignee`, `conversation_id`, `conversation`, `thread_root_id`, `parent_path`, `direct_counts`, `can_edit`, `can_delete`, `can_claim`, `relative_url`, `updated_by`
  - 会话面板专用语义字段：
    - `is_for_me: boolean`（服务端按决策 2 统一计算的「与我有关」归属）
    - `is_cross_chat: boolean`（`doc.conversation_id !== conversation_id`）
    - `is_goal_graph: boolean`（`root.mode !== "none" || doc.nodes.length > 1`）
    - `child_count: number`（该节点直属子节点数）

### 2. 分组与活跃计数规则（Web 与 iOS 共用纯规则）

| 分组顺序 | 标准状态枚举 | 中文标准词 | 默认展开 | 计入顶部活跃数 |
|---|---|---|---|---|
| 1 | `proposed` | 待拍板 | 展开 | 是 |
| 2 | `doing` | 推进中 | 展开 | 是 |
| 3 | `waiting` | 等待中 | 展开 | 是 |
| 4 | `in_review` | 待确认 | 展开 | 是 |
| 5 | `todo` | 待办 | 展开 | 是 |
| 6 | `paused` | 已暂缓 | 折叠 | 否 |
| 7 | `backlog` | 先存着 | 折叠 | 否 |
| 8 | `done` | 已完成 | 折叠 | 否 |
| 9 | `closed` | 已关闭 | 折叠 | 否 |

- 顶部「全部」计数 = 所有条目中状态属于前 5 类的条数；「与我有关」计数 = `item.is_for_me === true` 且状态属于前 5 类的条数。
- 同组内按 `updated_at DESC` 排序；空分组不渲染。

### 3. 核心交互时序：打开、就地拍板（透传 `conversation_id`）、无损引用与话题互斥

```mermaid
sequenceDiagram
  actor User as 用户
  participant Chat as ChatWorkspacePage / ConversationView
  participant Panel as ConversationTasksPanel / Sheet
  participant Drawer as TaskDetailDrawer / TaskDetailLoader
  participant Server as IM Server (task-graphs)

  User->>Chat: 点击顶栏任务图标 (群聊或私聊)
  alt 桌面端当前开着 Thread 栏
    Chat->>Chat: closeThread() 且置 desktopOpen=true
  else 非话题态
    Chat->>Chat: 切换 desktopOpen (按 userId 持久化)
  end
  Chat->>Panel: 展示本会话任务面板
  Panel->>Server: GET /im/v1/conversations/:id/task-activity
  Server-->>Panel: items (归属 ∪ 有权跨群, 含 is_for_me, 活跃优先<=500)
  Panel-->>User: 渲染「全部/与我有关」+ 九态行动优先分组

  User->>Panel: 点击一条待拍板任务
  Panel->>Server: GET /im/v1/task-graphs/:graphId?view=all
  Server-->>Drawer: 完整 TaskGraph
  Drawer-->>User: 原地弹出详情抽屉/Sheet (不跳离当前聊天)
  User->>Drawer: 点击「批准」(会话可写时透传 conversation_id)
  Drawer->>Server: POST /im/v1/task-graphs/:graphId/apply {conversation_id}
  Server-->>Chat: task_graph.changed 实时事件 + 聊天系统通知
  Panel->>Server: 失效重读 task-activity (同步分组与活跃数)
  Drawer-->>User: 详情实时更新，last_chat_id 保留，关闭后仍在当前会话

  User->>Drawer: 点击「回聊天讨论并引用」
  Drawer->>Chat: composerStoreFor + editComposerDraft 无损追加引用
  alt 存在本会话有效关联话题
    Chat->>Chat: openThread(threadRoot) (保留 desktopOpen 偏好，右栏切为话题)
  else 主时间线
    Chat->>Chat: 关闭详情并聚焦主输入框，保留原有未发草稿
  end
```

### 4. Agent Context 与随包内置 Skill 影响判断

- **Agent Context**：无影响。未修改任何 Agent 工具定义、系统提示词、上下文注入或历史恢复逻辑；服务端 `activity` 动作仅面向人类客户端会话任务面板。
- **随包内置 Skill**：无影响。已核对 `packages/personal-assistant/assets/skills/` 下各技能，不涉及会话任务侧栏布局变化，无需同步。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 核心改造：全普通会话（`!is_observer && !external_source`）顶栏无角标任务开关（激活态复用 `.chat-thread-follow[aria-pressed="true"]`）、桌面端按账号持久化的伴随式单右栏（`desktopOpen` 与 `isTasksRailVisible` 分离，跨会话跟随 + 与话题栏互斥）、窄屏全屏覆盖页（`inset: 0`）、行动优先九态分组与「全部 / 与我有关」活跃计数、就地 `TaskDetailDrawer`（透传可写 `conversation_id`、`composerStore` 无损追加引用、统一带 `return_chat` 进全景、无冗余返回链）与 `TaskEditor` 新建、实时同步与失权清除（投影至 M1 `[worker]` 与 `[reviewer]`） |
| `Desktop (macOS)` | `shared` | Desktop 主窗口直接复用 `src/IM/frontend` Web 前端，无需改动 Rust/Swift 宿主代码；共享 Web 单测与构建验收（投影至 M1 `[worker]`） |
| `Desktop (Windows)` | `shared` | Desktop 主窗口直接复用 `src/IM/frontend` Web 前端，无需改动 Windows 宿主或安装脚本；共享 Web 单测与构建验收（投影至 M1 `[worker]`） |
| `iOS` | `native-sync` | 原生同步：① 通过 `generate-client-contracts.ts` 同步 `GeneratedContracts.swift` 与 `NativeHTTPValidation.js`；② 扩展 `TaskActivity` 模型；③ `ConversationView` 全普通会话（`!is_observer && !external_source`）顶栏新增无角标 `checklist` 入口以 `.sheet` + 外层 `NavigationStack` 打开 `ConversationTasksView`（`ChatInfoView` 群任务直接 push 复用无嵌套 `NavigationStack`）；④ 实现同语义的「全部 / 与我有关」、活跃计数、九态分组、就地 `TaskDetailLoader`/`TaskNodeView`（`showsDismissButton: false`、透传可写 `conversation_id`、同栈 push `TaskGraphView`）与 `TaskEditorView` 新建、引用回聊/关联话题定位及切会话/失权自动收起（投影至 M2 `[worker]` 与 `[reviewer]`） |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 本需求仅涉及 IM 服务端只读任务聚合投影及 Web/Desktop/iOS 客户端交互，不触及 `apps/node` 节点运行时、协议或三系统 CLI 生命周期 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1：代码、契约与多端回归审查 | ① `activity` 聚合是否正确合并本会话归属与跨群编辑节点、严格拦截失权跨群源、按决策 2 逐态计算 `is_for_me`、消除 `root` 字段串染、正确合并 `updated_at` 并实现活跃优先 500 上限；② 契约生成产物是否全端同步无漂移；③ 就地写操作 `conversation_id` 透传、`composerStore` 无损追加、桌面单右栏状态机、退登/切号/失权清除与 iOS 导航结构是否符合设计无遗漏 | `change-code-review`（M1/M2 收口阶段） | 核对 diff、delta-spec、后端/前端/iOS 单元测试、`pnpm run check:client-contracts`、iOS 编译与原生测试结果，共享本 unit 证据记录 |
| 编组 2：Web/Desktop 真实产品体验与交互验收 | ① 群聊与 PA/Agent/真人私聊顶栏入口、无角标与激活态、九态分组与活跃计数、紧凑行可读性；② 桌面端切会话跟随、与话题栏单栏互斥（含从任务详情定位关联话题与关闭话题恢复）、窄屏全屏覆盖不自动遮挡；③ 就地详情拍板/新建/无损引用回聊/带返回链跳全景、实时刷新及只读/解散/未加入公开群/空态/跨群失权/错误重试是否真实可用顺手 | `frontend-experience-review` + `product-journey-review`（M1 实施后，共用同一 `--profile daily` 隔离运行栈） | 使用 `./scripts/e2e-up.sh --profile daily` 隔离实例（复用 `.e2e-daily.json` + 最小夹具）在浏览器实测桌面宽度（1440px / 1280px）与窄屏宽度（390px），核对真实画面、交互流与控制台零报错 |
| 编组 3：原生 iOS 真实客户端布局与导航验收 | ① iOS 群聊与私聊顶栏任务按钮位置、无角标、Sheet 展示与单手返回（及群详情复用无嵌套导航栈）；② 分组/筛选/紧凑行排版、就地详情（无重复关闭按钮）与新建 Sheet 嵌套导航、同栈 push 全景图、引用回聊与定位话题恢复、切会话不自动弹出 | `frontend-experience-review` + `product-journey-review`（M2 实施后） | 按 `docs/development/frontend-experience.md`（涉及 iOS 布局与导航），在 iOS Simulator 连接 `--profile daily` 隔离 IM 实测受影响流程并留存验证记录 |

## 契约层增量 (delta-spec)

- **IM (`task-graphs`)**：目标 `docs/specs/im/task-graphs.md`，增量见 [specs/im/task-graphs.md](specs/im/task-graphs.md)（将「群任务视图」扩展为全普通会话统一的本会话任务视图、行动优先九态分组、桌面端伴随栏跟随与话题栏互斥、就地详情/新建与失权清除保证）。
- **IM (`ios-client`)**：目标 `docs/specs/im/ios-client.md`，增量见 [specs/im/ios-client.md](specs/im/ios-client.md)（补充原生 iPhone 全普通会话顶栏任务入口与同语义 Sheet 就地交互保证）。
- **IM (`web-chat-ux`)**：`no spec delta`（会话内任务协作与面板交互契约归口于 `docs/specs/im/task-graphs.md`，不跨文件重复定义）。
- **IM (`desktop-client`)**：`no spec delta`（Desktop 主窗口复用 Web 前端，无新增原生宿主保证）。
- **Gateway (`task-graphs`)**：`no spec delta`（未改变 Agent 工具、唤醒或权限执行语义）。

## 风险与回退

- **风险 1：`isNodeForMe` 口径与 `focus` 出现未预期的用户体验分叉**
  - **缓解**：将决策 2 逐态规则固化为 `apps/im-server/src/task-graphs.ts` 中的独立纯函数并编写详尽矩阵单测（覆盖个人空间、1v1 Agent 私聊、真人私聊、公开/私密群、多节点父子节点及跨群场景），重点验证 `doc.conversation_id` 归属判定。
- **风险 2：就地写操作漏传 `conversation_id` 或在只读会话误传导致报错**
  - **缓解**：仅在当前会话 `can_write === true` 时透传 `conversation_id`；后端/前端单测分别验证就地拍板/编辑后 `node.last_chat_id` 保留为当前会话、`task_node_chat_activity` 刷新，以及只读会话不触发写入。
- **风险 3：桌面端右栏状态机在打开/关闭话题、切号、失权或宽窄屏切换时残留或误翻转**
  - **缓解**：按决策 3 严格分离持久化 `desktopOpen` 与派生 `isTasksRailVisible`；`localStorage` 按 `userId` 分键；前端单测覆盖话题切换、403/404 失权、退登切号与窄屏复位全路径。
- **回退方案**：因 `task-activity` 为纯向后兼容的增量字段扩充且无数据库 schema 变更，若出现严重回归可直接回退客户端 UI 改动与后端扩充逻辑，不影响任何持久任务图数据。

## 一次性部署迁移

无。本变更不修改 SQLite 表结构，也不需要一次性历史数据迁移。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离日常验收栈（含 `im-server` + Web 前端 + PA + P/E/Q 阵容） | `./scripts/e2e-down.sh` | `./scripts/e2e-up.sh --profile daily` | 读取 `.e2e-daily.json` 中的 `im_url` 并执行 `curl -fsS "${IM_URL}/healthz"` |
| 后端/前端窄测试（无常驻服务） | 无常驻服务 | `pnpm --filter @nano/im-server test` / `pnpm --filter @nano/im-frontend test` / `pnpm run check:client-contracts` | 命令退出码为 0 |
| 原生 iOS 客户端（M2） | 关闭模拟器实例 | `xcodebuild -project src/IM/ios/NanoIM.xcodeproj -scheme NanoIM -destination 'platform=iOS Simulator,name=<可用设备名>' build` | 编译成功且模拟器可连接隔离 `${IM_URL}` 登录 |

**Review 驱动方式**：
- **M1**：先运行契约同步检查（`pnpm run check:client-contracts`）、`apps/im-server` 与 `src/IM/frontend` 窄测试；随后启动 `./scripts/e2e-up.sh --profile daily` 隔离栈，复用 `.e2e-daily.json` 凭据并按下方夹具准备补充场景，在浏览器桌面端（1440px / 1280px）与窄屏（390px）实测全部必验旅程。
- **M2**：先运行 iOS 契约校验与 Swift 测试/编译，再使用可用 iOS Simulator 连接同一 `--profile daily` 隔离 IM 实例实测群聊与私聊顶栏入口、Sheet 分组筛选、就地详情/新建、同栈全景图、引用回聊/定位话题及切会话行为。

**验收前置**：
- **日常基线资源**：由 `./scripts/e2e-up.sh --profile daily` 自动创建并写入工作树 `.e2e-daily.json`（提供主真人账号、PA 私聊、专业数字员工私聊与协作群聊）；无需外部第三方凭据。
- **本次需补充的最小夹具**（实施者在隔离栈内通过 IM HTTP API / 测试夹具脚本准备并在证据中记录 ID，reviewer 可直接复用或重跑）：
  1. 第二名公司真人账号（用于「真人 1 对 1 私聊」「切换账号隔离」「私密群移出失权」「跨群收紧权限」验证）；
  2. 一个主账号尚未加入的公司公开群（验证未加入公开群只读任务查看）；
  3. 一个含已完成与未完成任务的已解散群（验证解散群历史只读任务查看）；
  4. 一个跨群编辑任务样本（A 群建图、B 群编辑后将 A 群收紧/移出测试用户，验证 B 群不泄漏摘要与计数）。
- **M2 本机硬件/运行时前置**：需本机已安装 Xcode 与可用 iOS Simulator 运行时，M2 开始前以 `xcrun simctl list devices available` 核实可用设备名。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 契约/后端会话任务聚合与 Web/Desktop 会话内任务面板 | 无 | G1 | `packages/product-contracts/src/im-task-http.ts`, `src/IM/ios/NanoIM/Client/GeneratedContracts.swift`, `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`, `apps/im-server/src/task-graphs.ts`, `apps/im-server/tests/`, `src/IM/frontend/src/features/tasks/`, `src/IM/frontend/src/features/chat/`, `src/IM/frontend/src/i18n/{zh,en}.json` | **[reviewer]** 在 `--profile daily` 隔离栈的 Web 桌面端（1440px/1280px）与窄屏（390px）实测通过：① 群聊、PA 私聊、Agent 私聊、真人私聊顶栏均有无角标任务开关（激活态清晰，非普通观察/外部影子会话不误现），已解散群与未加入公开群仅展示只读视图；② 桌面端切会话时右侧任务栏保持打开并自动切换会话任务，打开话题（含任务详情定位关联话题）平滑切为话题栏而不丢失常开偏好、话题态点任务按钮一次切回任务栏、关话题后按预期恢复，窄屏全屏覆盖且切会话不自动遮挡聊天；③ 「全部 / 与我有关」活跃计数仅统计前 5 态，九态按行动优先级分组（前 5 展开、后 4 折叠，空组不显示），紧凑行无冗余状态徽章且正确呈现负责人、多节点目标进度/所属目标与提示，跨群失权任务不泄漏；④ 点击任务原地打开详情抽屉（无冗余「← 返回聊天」）完成拍板/改态/编辑/删除（保留 `last_chat_id` 与活动记录）、通过无损追加引用回聊（不覆盖已有草稿）、根节点与子节点均能带返回链进全景图，点击 `+` 原地新建默认归属当前会话，实时同步、加载/失败重试与切号/失权清除均符合 `spec.md`。<br>**[worker]** ① 后端单测覆盖 `task-activity` 归属∪跨群并集、源群失权过滤、`isNodeForMe` 逐态矩阵（含多节点根与跨群源会话判定）、`updated_at` 合并、子节点无 `root` 字段串染及活跃优先 500 上限；② 前端单测覆盖全普通会话开关、桌面 `desktopOpen` 与 `isTasksRailVisible` 状态机及按账号隔离、窄屏复位、九态分组/折叠/活跃计数、就地写操作 `conversation_id` 透传、`composerStore` 无损追加引用、根节点/子节点进全景与 `stale-while-error`；③ `pnpm run check:client-contracts`、`pnpm --filter @nano/im-server test`、`pnpm --filter @nano/im-frontend test` 与前端构建全绿。 |
| M2 | 原生 iOS 全会话顶栏入口与本会话任务 Sheet | M1 | G2 | `src/IM/ios/NanoIM/Features/Tasks/TaskModels.swift`, `src/IM/ios/NanoIM/Features/Tasks/ConversationTasksView.swift`, `src/IM/ios/NanoIM/Features/Tasks/TaskGraphView.swift`, `src/IM/ios/NanoIM/Features/Tasks/TaskEditorView.swift`, `src/IM/ios/NanoIM/Features/Chat/ConversationView.swift`, `src/IM/ios/NanoIM/Features/Chat/ChatInfoView.swift`, `src/IM/ios/` 测试文件 | **[reviewer]** 在 iOS Simulator 连接 `--profile daily` 隔离栈实测通过：① 群聊、PA 私聊、Agent 私聊与真人私聊顶栏均有无角标任务入口，点击以 Sheet 呈现本会话任务（群详情原有入口直接 push 复用无嵌套导航栈），观察/外部影子会话不误现，只读/未加入公开群不显示写入操作；② 「全部 / 与我有关」活跃计数、九态行动优先分组与紧凑行与 Web 语义一致；③ 点击任务原地 push 详情（无重复「关闭」按钮）完成拍板/改态/编辑/删除（保留最后更新聊天）、同栈 push 进入目标全景图、无损引用回聊或定位关联话题，点击 `+` 原地新建归属当前会话；④ 实时事件刷新、失败重试与切会话/退登/失权自动关闭符合 `spec.md`。<br>**[worker]** ① `TaskActivity` 扩展解码兼容新旧字段，iOS 契约校验测试通过；② `xcrun simctl list devices available` 核实模拟器，原生编译（`xcodebuild`）与 iOS 单元测试/回归测试通过；③ 保留模拟器实测记录与问题核对摘要。 |
