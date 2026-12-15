# feat-982: 统一身份名片、快捷 @ 与周边身份体验 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- **Web / Desktop 共享前端**（`src/IM/frontend/src/`）：
  - `features/chat/components/person-popover.tsx`、`actor-profile-popover.tsx`、`agent-activity-popover.tsx` 及其 CSS：当前并存三套身份弹层，各自只服务一类对象，视觉、归属信息与主操作割裂；本 unit 将其统一收敛为 `identity-card-popover.tsx` 并删除三套旧组件与旧样式。
  - `features/chat/components/message-pane.tsx` 与 `features/chat/components/thread-column.tsx`：负责主时间线与话题的消息头像点击/长按路由、发送者名字渲染、正文 `@mention` 芯片点击、聊天顶栏身份入口与草稿插入 `@mention`。
  - `features/chat/chat-workspace-page.tsx` 与 `features/chat/components/group-settings.tsx`：负责构建 `groupMembers`、`mentionCandidates`、群设置成员列表点击与 `openDirectChatWithContact`。
  - `features/chat/components/mention-picker.tsx` 与 `features/chat/chat-types.ts`：负责群聊 `@` 候选行渲染（当前副列展示裸 `@{c.user_id}`）。
  - `features/tasks/task-wait.tsx`、`features/tasks/task-detail-drawer.tsx`、`features/tasks/conversation-tasks-panel.tsx`：负责任务详情 `TaskAssigneePill`（当前真人弹无操作的 `ActorProfilePopover`，Agent 无论模式一律弹依赖 Work 接口的 `AgentActivityPopover`），且 `task-detail-drawer.tsx` 与 `conversation-tasks-panel.tsx` 硬编码检测 `.chat-agent-activity` 防止 Radix `Dialog` 在操作浮层时误关。
  - `i18n/zh.json`、`i18n/en.json`：中英文严格对称的文案键。
- **iOS 原生客户端**（`src/IM/ios/NanoIM/`）：
  - `Features/Chat/ChatContactCard.swift`、`Features/Agents/AgentActivityView.swift`、`Features/Chat/ChatWorkNavigation.swift`：当前分为普通名片 Sheet（含「提及」按钮、缺管理人归属、单聊仍展示「发消息」、缺本人态与 404 只读降级）与全局活动 Sheet（缺管理人归属与「发消息」按钮）。
  - `Features/Chat/ChatMessageView.swift`、`ConversationView.swift`、`ThreadView.swift`：负责主时间线与话题的消息头像点击/长按手势、消息级 `.contextMenu` 作用域、顶栏点击，以及群聊/话题 `@` 候选列表（当前硬编码 `"Agent"` / `"助手"` / `"真人"`）。
  - `Features/Chat/ChatInfoView.swift`：当前 `directory` 仅在打开「添加成员」Sheet 时加载，群详情与群成员列表缺少联系人归属副标题，且成员不可点开身份 Sheet。
- **后端 / 共享契约**：`packages/product-contracts/src/im-contacts.ts` 与 `apps/im-server/` **无需修改**。`Contact` 契约已完整返回 `owner_display_name`、`owner_user_id`、`username`、`signature`、`role`、`work_mode`、`status`、`health`、`node_name`、`lifecycle_disabled`。

### 既有约束

- 严格遵守 `AGENTS.md` 包边界：`src/IM/frontend` 与 `src/IM/ios` 仅消费既有 IM HTTP/WS 契约，不绕过或改写 `docs/specs/im/auth-tenancy.md` 统一权限矩阵。
- Web 与 Desktop（macOS / Windows）共享 `src/IM/frontend/src/`，所有响应式断点与弹层定位须同时兼容桌面宽屏与 `<= 767px` 窄屏；iOS 为原生 SwiftUI 客户端（`native-sync`），不复用 WebView。
- `zh.json` 与 `en.json` 键树须保持严格对称，遵循现有 `i18n.test.ts` 校验。
- PA 不展示签名、空签名不占位（`feat-942` / `feat-951` 既有约束），他人 PA 不对外暴露工作记录与配置入口，双头像只读观察会话顶栏不误绑单个 Agent。
- 外部渠道未映射发送者（`avatar_id` 以 `external:` 开头）绝不能误绑为站内同事或触发 `@提及`。
- 单人本机精简态（Web `isSoloPersonalOnly` / iOS `teamDiscoveryEnabled == false`）下，不提供 `/people/:userId` 团队发现链接。

### 可复用能力

- **复用** `bindAnchoredPopover`（`src/IM/frontend/src/features/chat/components/bind-anchored-popover.ts`）：统一处理桌面锚定定位、视口翻转、外部点击关闭、`Escape` 回焦与窄屏底部弹层适配；保留原 `person-popover.tsx` 中的 `swallowBackdropClick` 机制防止关闭名片时穿透关闭底层 `GroupSettings` 抽屉。
- **复用** `["contacts", selfUserId]` React Query 缓存与 `listContacts`（Web）及 `IMClient.contact(userID:)` / `ContactDirectoryPages` / `store.agentContacts`（iOS）：直接提供归属人、在线/健康态、停用态、工作模式与签名，不新增后端接口。
- **复用** `workReads.activity` / `subscribeUserStream`（Web `agent-work-api.ts`）与 `AgentActivityPage` / `AgentActivityPresentation`（iOS）：仅对满足 `work_mode === "global"`、未停用且当前用户有权查看 Work（且非 `work_record_deleted` 消息锚点）的 Agent 挂载内联运行态区块。
- **替换移除** `PersonPopover`、`ActorProfilePopover`、`AgentActivityPopover`：在 M1 中统一替换为单一 `IdentityCardPopover` 并直接删除三套旧组件及旧 CSS，同步迁移既有单测，避免双轨残留。
- **复用** `openDirectChatWithContact` / `createConversation`（Web）与 `client.message(_:from:open:)`（iOS）：统一发起 1:1 私聊。

### 相关历史

- `feat-942-agent-details`：确立了非 PA 助手签名展示（PA 无签名、空签名不占位）、单线程入口隐藏但历史只读兼容、以及紧凑页头语义。
- `feat-951-people-profiles`：确立了以人为中心的通讯录、个人主页 `/people/:userId` 与真人手写签名，同时将 `PersonPopover` 精简为单人轻量名片（但留下了仅限真人且含「`@ 提及`」按钮的分叉）。
- `feat-952-ios-agent-parity`：确立了 iOS `ChatContactCard`、`AgentActivityView` 动态高度贴合与 `PersonProfileView` / `AgentProfileView` 导航结构。
- `refactor-945-agent-presence`：统一了三态头像在线/异常/离线快照（`contactPresenceStatus`）。

## 架构总览

本方案用单一身份解析与呈现模型替换三套割裂弹层，并将「查看身份」与「一步 `@`」职责彻底分离：

```mermaid
flowchart LR
  subgraph Triggers["各身份触点（Web / Desktop & iOS）"]
    T1["消息头像 · 主时间线/话题"]
    T2["聊天顶栏 · 单聊头像/标题"]
    T3["正文 @mention 芯片"]
    T4["群设置成员列表"]
    T5["任务负责人芯片"]
  end

  subgraph Core["统一身份模型"]
    R["身份解析器 (Actor + Contact + 权限/会话上下文)"]
    C["统一轻量名片 (IdentityCardPopover / 统一原生 Sheet)"]
    W["可选内联工作状态区 (仅可看 Work 且未停用的全局 Agent)"]
  end

  subgraph Mention["群聊一步 @（与名片解耦）"]
    MD["桌面端：悬停发送者名字显 @名字，点击插入"]
    MM["手机端 / iOS：长按头像 450ms 直接插入"]
    MP["Web & iOS @ 候选选择器：@username / Agent 归属副标题"]
  end

  T1 --> R
  T2 --> R
  T3 --> R
  T4 --> R
  T5 --> R
  R --> C
  C -.-> W
```

- **改前**：头像点击按「是否可看 Work」「是否写了签名」「是否真人同事」走三条独立组件链路；无签名普通 Agent 与他人公开 PA 成为死头像；全局 Agent 弹层丢失归属与发消息；名片混入「`@ 提及`」按钮且只对真人生效；群成员点 Agent 直接整页跳离聊天；Web `@` 候选行露裸 `user_id`，iOS `@` 候选行硬编码 `"Agent"`/`"助手"`/`"真人"`。
- **改后**：全部身份触点统一解析为 `IdentitySubject` 渲染同一张轻量名片（头部头像/名称/有权限时的主页入口 + 角色与可点管理人归属 + 可选签名 + 按需内联工作状态区 + 按条件显示的「发消息」/「工作记录」/「账号资料」动作，零裸 ID、零名片内「`@ 提及`」按钮）；群聊快捷 `@` 由桌面端「悬停并点击发送者名字」与手机/iOS 端「长按头像」统一承接真人和 Agent。

## 关键决策

1. **所有身份触点共用唯一 `IdentityCardPopover`（Web，彻底删除旧三套组件）与统一增强的原生 Sheet（iOS）。**
   - 理由：彻底消除无签名普通 Agent 与他人公开 PA 的不可点击盲区，同时让全局 Agent 在查看实时状态时保留身份头像、归属人、「发消息」与资料主页入口；删除旧组件避免双轨漂移。
   - 拒绝备选：在旧三套组件上分别打补丁或保留薄兼容导出——会留下重复维护与误用风险。
   - 风险：全局 Agent 名片高度比纯真人略高；通过紧凑排版、可折叠子执行列表与 `max-height` 内部滚动控制，在 390px 窄屏使用底部抽屉避免遮挡越界。

2. **名片内彻底移除「`@ 提及`」按钮；群聊一步 `@` 按端态分离为「桌面悬停并点击发送者名字」与「手机 Web / iOS 长按消息头像」。**
   - 理由：匹配用户明确参考的飞书自然心智（左键/轻点头像=看名片，桌面点名字/手机长按头像=直接 `@`），真人和 Agent 统一支持，避免移动端小字发送者名字误触。
   - 拒绝备选：保留名片内「`@ 提及`」按钮，或在桌面端用右键头像菜单——前者心智错位且需要两步点击，后者缺乏悬停可发现性。
   - 风险：iOS 外层 `.contextMenu` 若继续包裹头像会拦截长按；通过将消息级 `.contextMenu` 移入 `ChatMessageView` 仅包裹气泡内容区（不包裹 `senderAvatar`）彻底隔离。Web 手机端长按同时保留键盘 `Enter`/`Space` 打开名片的可达性（仅抑制刚完成长按触发后的合成点击）。

3. **名片底部「发消息」按钮严格按可联系资格与当前上下文裁决，不展示无效或冗余主按钮。**
   - 规则：仅当目标非本人、未停用（`lifecycle_disabled !== true`）、未删除（`is_deleted !== true`）、对当前用户存在可见 `Contact` 联系资格、且当前不处于与该目标的 1:1 私聊中时显示「发消息」；在任务详情与群成员列表中打开他人或可联系 Agent 名片时均显示「发消息」。

4. **名片归属人信息直接消费现有 `Contact.owner_display_name` / `owner_user_id`，主区域移除裸 `agent_id` / `user_id`。**
   - 理由：后端 `Contact` 已按权限返回归属人字段，无需改协议；当团队发现启用且管理人对当前用户可见时，管理人名字可直接跳转 `/people/:ownerId`（iOS 推入 `PersonProfileView`）；排障所需 ID 仍完整保留在助手详情「助手资料」区。

5. **真人 1:1 单聊顶栏与 Agent 1:1 单聊顶栏均做到头像 + 标题/签名对称可点，且遵守 PA 无签名约定。**
   - 规则：真人单聊顶栏整体（头像 + 标题 + 可选签名）作为单一直达 `/people/:userId` 的链接（当团队发现开启且对方可见时）；Agent 单聊顶栏整体（头像 + 标题 + 非 PA 可选签名；PA 与无签名普通 Agent 顶栏仅显示标题、不额外伪造副标题）打开统一身份名片（含归属人、实时状态与工作记录，隐藏冗余「发消息」），只读历史 Agent 私聊顶栏同样可点开只读名片。

6. **群设置成员列表原地弹出统一名片，不再在点击 Agent 行时整页跳离聊天。**
   - 理由：与群内点击真人成员保持一致；Web 通过 `swallowBackdropClick` 防止点击遮罩关闭名片时连带关闭底层群设置抽屉；iOS 在 `ChatInfoView` 启动时加载联系人目录，避免依赖「添加成员」Sheet，且规避嵌套 `.sheet` 冲突。

7. **Web 与 iOS 群聊/话题 `@` 候选列表统一展示可读副信息（真人 `@username`，Agent 归属人），彻底告别裸 `user_id` 与无区分的 `"Agent"`/`"助手"`。**
   - 理由：两端均已有联系人数据来源，统一展示真人 `@username` 与 Agent 归属（`我的个人助手` / `<owner>的个人助手` / `我管理` / `由 <owner> 管理`），多 Agent 群辨认零歧义。

## 接口与数据流

无新增后端 HTTP/WS 接口，全部数据复用现有契约：

1. **Web 端统一解析模型 `resolveIdentitySubject`**：
   - 输入：`actor`（来自消息发送者、群成员、正文 mention 或任务 `TaskActor`）、`contacts`（`["contacts", selfUserId]`）、`selfUserId`、`teamDiscoveryEnabled`（`!isSoloPersonalOnly`）、`inDirectWithPeer`、`workRecordDeleted`（来自消息锚点 `Boolean(message.work_record_deleted)`）、`fallbackRuntimeState`（任务页兜底）。
   - 边界态规则：
     - **外部未映射发送者**（`actor.avatar_id?.startsWith("external:")`）：消息头像与名字保持非交互态（不可点开名片，不绑定站内同事，不触发快捷 `@`）。
     - **已停用 Agent**（`contact?.lifecycle_disabled === true`）：打开名片展示头像、名称、归属与「已停用」徽章及提示，隐藏「发消息」与 Work 区块；主人仍可保留「配置」入口，访客保留可访问的只读资料入口。
     - **已删除 / 失权 / 不在通讯录的对象**（`actor.is_deleted === true` 或 `!contact && !isSelf`）：打开只读名片展示名称与「已删除」/角色标签，隐藏「发消息」、主页链接、归属人链接、Work 与配置入口。
     - **`work_record_deleted === true`**：若该条消息已删除执行记录，强制 `showWork = false`，不挂载活 Work 轮询。
     - **单人精简态（`!teamDiscoveryEnabled`）**：抑制非本人的 `/people/:userId` 与管理人主页链接（仅展示纯文本归属人名）。
   - 解析输出：
     - `kind`: `"human" | "agent"`、`displayName`、`avatarActor`、`presenceStatus`
     - `subtitleKind`: 真人 `@username`（本人标 `我`）；PA 归属（`我的个人助手` / `<owner> 的个人助手`）；普通/全局 Agent 归属（`数字员工 · 我管理` / `数字员工 · 由 <owner> 管理`）
     - `ownerLink`: 仅当 `teamDiscoveryEnabled` 且归属人对当前用户可见且非本人时指向 `/people/:ownerUserId`
     - `profileHref`: 真人（非本人）且可见且 `teamDiscoveryEnabled` → `/people/:userId`；本人 → `/settings/account`；非 PA 可见 Agent（或本人 PA）→ `/settings/agents/:agentId`；他人公开 PA 为 `null`（通过管理人主页与「发消息」协作）
     - `signature`: 真人签名或非 PA Agent 签名（PA 恒为空）
     - `showWork`: `kind === "agent" && contact?.work_mode === "global" && (contact.role !== "personal" || isOwner) && !lifecycleDisabled && !actor.is_deleted && !workRecordDeleted`
     - `canMessage`: `!isSelf && !inDirectWithPeer && !lifecycleDisabled && !actor.is_deleted && Boolean(contact) && Boolean(onStartDirectChat)`
     - `canConfigure`: `kind === "agent" && isOwner && !actor.is_deleted && Boolean(contact)`

2. **Web 端一步 `@`、正文 `@mention` 与 `ThreadColumn` 接线**：
   - 泛化 `insertMention(target: { userId: string; displayName: string }, rootId?: string)`：统一支持真人与 Agent，话题模式直接聚焦既有 `threadInputRef.current`（替代 DOM 查询）。
   - **桌面端**（`!isMobile` 且可写非外部非解散群聊/群话题、发送者非本人、非 `external:` 且仍在 `conversation.participants` 中）：`message-pane.tsx` 主时间线与 `thread-column.tsx` 话题列表的发送者名字均渲染为 `.chat-sender-mention-btn`，悬停显示强调色前置 `@`，点击调用 `insertMention`。
   - **手机端**（`isMobile` 且同上可提及条件）：消息头像按钮使用 `useLongPress`（`450ms`、`> 6px` 位移取消、屏蔽 `contextmenu`），长按触发 `insertMention` 并抑制紧随的合成 `click`；短按与键盘 `Enter`/`Space` 正常通过 `onClick` 打开 `IdentityCardPopover`。
   - **正文 `@mention` 芯片**：所有非 `unknown` 的已解析 `@mention`（含真人同事、本人与所有 Agent）统一路由到 `IdentityCardPopover`；`@unknown` 保持非交互静态芯片，引用预览 `<Link>` 内不嵌套 `<button>`。

3. **Web 任务模块闭环（`task-wait.tsx` + `task-detail-drawer.tsx` + `conversation-tasks-panel.tsx`）**：
   - `IdentityCardPopover` 根容器统一带 `data-identity-card="true"`（以及 `.chat-identity-card`）；更新 `task-detail-drawer.tsx`（`isIdentityPopoverEvent` + `onEscapeKeyDown` / `onPointerDownOutside` / `onInteractOutside`）与 `conversation-tasks-panel.tsx` 的 Escape 守卫，统一匹配 `[data-identity-card="true"]`，防止在模态任务抽屉内操作名片或按 `Escape` 误关整个任务抽屉。
   - `TaskAssigneePill` 内部直接订阅同一缓存键 `useQuery({ queryKey: ["contacts", selfUserId], queryFn: ({ signal }) => listContacts("", undefined, signal), enabled: Boolean(selfUserId), staleTime: 30_000 })`，在从 Chat 进入时零冗余请求、在直接访问/刷新 `/tasks` 时自动加载联系人。
   - `TaskAssigneePill` 在 `inRouter` 下通过 `createConversation({ type: "direct", title: contact.display_name, participants: [contactActor(contact)] })` + `invalidateQueries(["chat", "conversations"])` + `navigate(\`/chat/${chat.id}\`)` 挂载 `onStartDirectChat`；移除 `task-detail-drawer.tsx` 仅匹配 `pa_` 的旧 `canConfigureAgent` 启发式，改由 `resolveIdentitySubject` 基于 `contact` 所有权裁决。

4. **iOS 端数据流、手势作用域与组件收敛**：
   - **解除 `.contextMenu` 手势冲突**：在 `ConversationView.swift` 与 `ThreadView.swift` 中，将消息级 `.contextMenu { messageActions(message) }` 移入 `ChatMessageView`，仅绑定在消息气泡/内容列（`bubbleContent`）上，不再包裹 `senderAvatar`；`senderAvatar` 上使用互斥的轻点与长按组合手势（`LongPressGesture(minimumDuration: 0.45)` 触发 `UIImpactFeedbackGenerator(style: .light)` + `onLongPressMention`，且长按触发后抑制松手点按；非可提及场景退回普通 `Button`）。
   - **`ChatContactCard` 增强**：
     - 支持 `isSelf`（当 `target.id == store.user.id` 时显示「我」标签与「编辑资料」跳 `SettingsAccountView`，隐藏「发消息」）；
     - 展示 Agent 管理人归属行（`owner_display_name`，当 `teamDiscoveryEnabled` 且 `owner_user_id` 有效时 `NavigationLink` 至 `PersonProfileView`）；
     - 他人公开 PA（`contact.role == "personal" && !contact.isManaged(by: store.user)`）隐藏「查看主页」（通过管理人链接与「发消息」协作），与 Web 及 `PersonProfileView` 口径一致；
     - `hideMessageAction: Bool` 在 1:1 单聊顶栏/对端头像传入 `true`，`contact.lifecycle_disabled == true` 时隐藏「发消息」并展示已停用提示；
     - 拉取 `contact(userID:)` 返回 `403`/`404`（失权或已删除）时降级展示基于 `target.actor` 的只读身份卡（名称 + 角色/不可联系提示，无「发消息」/「查看主页」），仅网络故障保留重试按钮；
     - 彻底移除底部「提及」按钮。
   - **`AgentActivityView`（全局 Agent Sheet）增强**：
     - 头部身份下方展示管理人归属（`teamDiscoveryEnabled` 且 `owner_user_id` 有效时可推入 `PersonProfileView`）；
     - 新增 `showMessageAction: Bool`（群聊/话题/观察会话/群成员为 `true`，1:1 单聊或 `lifecycle_disabled == true` 为 `false`），在底部动作区与「查看工作记录」并列提供「发消息」按钮；保留 `AgentActivityPresentation.fittedSizing` 动态贴合高度（同步实测更新最小/最大高度以防裁切）。
   - **`ConversationView` & `ThreadView` 补齐**：
     - `ThreadView` 补齐 `card` 状态、`ConversationContacts` modifier、`openCard` 与 `onLongPressMention`（调用话题 `appendMention`）；
     - `ConversationView` 单聊顶栏在 `write_blocked_reason != nil`（如历史只读 Agent 私聊）时也允许点开只读名片（`hideMessageAction: true`）；
     - `ConversationView` 与 `ThreadView` 的 `@` 候选列表复用统一副标题辅助函数，按已加载联系人展示真人 `@username` 与 Agent 归属（`我的个人助手` / `<owner>的个人助手` / `我管理` / `由 <owner> 管理`，联系人未就绪时回退角色名）。
   - **`ChatInfoView` 联系人加载与安全呈现层级**：
     - 在 `ChatInfoView` 主视图加载阶段（`.task` / `.contactDirectory(directory, ...)`）同步加载联系人目录，确保 `membersPreview` 与 `showingMembers` 打开即有完整归属与 Work 资格；
     - 避免 SwiftUI 嵌套 `.sheet` 冲突：在 `ChatInfoView` 主体横向 `membersPreview` 点成员直接触发 `ChatInfoView` 上的身份 Sheet；在 `showingMembers` Sheet 的 `NavigationStack` 内点击成员行时，先收起 `showingMembers` 并在 `onDismiss` 回调中顺滑拉起同一 `ChatInfoView` 上的身份 Sheet（或 `ChatWorkDestinations` 的 `AgentActivityView`）。

## 五端对齐矩阵

| 平台 | 处置方式 | 影响与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 改造 `src/IM/frontend/src/`：统一 `IdentityCardPopover`（删除旧三套组件）、桌面悬停点名字 `@`、手机窄屏长按头像 `@`、顶栏对称、群设置原地名片、新版 `MentionPicker` 与任务 `TaskAssigneePill`/`TaskDetailDrawer`/`ConversationTasksPanel`；在隔离 `--profile daily` 真实栈（1280px 桌面 + 390px 手机）验证并录屏 |
| `Desktop (macOS)` | `shared` | 主窗口复用 `src/IM/frontend` 构建产物，不改原生 Tauri/宿主代码；由 Web 端桌面 1280px 实测与前端构建覆盖 |
| `Desktop (Windows)` | `shared` | 主窗口复用 `src/IM/frontend` 构建产物，不改 Windows 宿主代码；由 Web 端桌面 1280px 实测与前端构建覆盖 |
| `iOS` | `native-sync` | 同步改造 `src/IM/ios/NanoIM/`：`ChatContactCard`、`AgentActivityView`、`ChatWorkNavigation`、`ChatMessageView`、`ConversationView`、`ThreadView`、`ChatInfoView`；运行 `./src/IM/ios/scripts/build.sh unit-test` 并在隔离 iOS 模拟器（连本地 `--profile daily` IM）实测长按头像 `@`、Sheet 动态高度贴合与群成员名片并录屏 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 不改动 `apps/node/`、节点 RPC 或执行运行时逻辑，仅前端/客户端消费既有 `Contact` 与 `work/activity` 投影 |

## 前端原型

- **要通过原型判断的设计决定**：
  1. 全身份统一轻量名片的信息层级（头像/名称/归属人链接/签名/全局 Work 内联区/底部「发消息」与「工作记录」权重），以及去除名片内「`@ 提及`」按钮与裸 ID 后的自明性；
  2. 桌面端悬停发送者名字显 `@名字` 点击插入、手机 390px 端长按头像 450ms 插入的交互节奏与无抖动表现；
  3. 1:1 单聊顶栏对称入口（真人直达主页、Agent 弹名片且自动隐藏冗余「发消息」、PA 顶栏不伪造签名副标题）与观察会话双头像边界；
  4. 群设置抽屉与本会话任务栏中点击任意真人/Agent 原地弹出同一名片的空间与遮挡关系；
  5. 群聊 `@` 候选列表用 `@username` 与归属人替换裸 `user_id` 后的可读性。
- **原型入口**：[prototype.html](prototype.html)（Web 独立交互原型；iOS 原生端按规范默认跳过 HTML 原型，交互规格见上文「接口与数据流」与下文验收标准）。
- **用户目标与体验方案**：用户在聊天与任务中随时确认对象是谁、归属哪位同事、当前工作状态，并直接发私聊、进主页或在群里一步 `@`；Web 桌面端在锚定浮层完成浏览，390px 窄屏切换底部抽屉，不丢失当前聊天滚动位与输入草稿。
- **用户需要判断的问题**：名片信息层级是否清爽、全局 Agent 的工作状态区与「发消息」并存是否不拥挤、桌面悬停名字 `@` 与手机长按头像 `@` 是否自然顺手、群成员与任务负责人原地弹名片是否消除跳转割裂（用户已审阅原型并回复 `ok，开始干` 确认）。
- **呈现方式与覆盖范围**：4 个场景页签（`1 群聊名片与快捷 @`、`2 单聊顶栏与观察会话`、`3 群设置成员列表`、`4 本会话任务负责人`），基于真实 Crewden `AppShell` 与聊天布局承载增量交互，覆盖 1280px 桌面与 390px 手机双视口及全局助手 5 态（运行中/空闲/离线/Work 失败/已停用）与发消息失败重试。
- **交互边界**：左侧主导航与非演示过滤条为静态背景；点击「标出本次新增」可开/关橙色虚线标注且不重置状态；橙色顶栏按钮仅用于模拟状态、发消息失败与视口切换。

### 现有 UX grounding

| 当前产品入口 | 画面与操作基线 | 沿用或改善的体验及原因 | 本次设计 |
|---|---|---|---|
| 群聊/话题消息头像与名字（`message-pane.tsx` / `thread-column.tsx`） | 仅真人同事、可看 Work 的全局 Agent 与有签名普通 Agent 可点头像；无签名普通 Agent 与他人 PA 不可点；真人名片含「`@ 提及`」按钮 | 消除死头像与三套弹层割裂；把「看名片」与「快捷 `@`」按直觉分开 | 全身份点头像开统一名片（含归属人、发消息、按需 Work，无 `@` 按钮）；桌面悬停点名字 `@`，手机长按头像 `@` |
| 单聊/观察会话顶栏（`message-pane.tsx`） | 真人单聊仅标题/签名可点、头像无反应；Agent 单聊桌面端仅头像可点、无签名普通 Agent 与他人 PA 不可点 | 消除顶栏点击盲区，避免 1:1 单聊内重复「发消息」，保持 PA 无签名约束 | 真人单聊头像+标题/签名整体直达主页；Agent 单聊整体开统一名片并隐藏「发消息」（PA 与无签名普通 Agent 顶栏仅标题）；观察会话双头像保持不误绑 |
| 群设置成员列表（`group-settings.tsx`） | 点真人原地弹 `PersonPopover`，点 Agent 直接 `navigate` 跳离群聊；Agent 副标题仅「在线 · 数字员工」 | 保留群聊阅读上下文，让群里一眼分清谁的 Agent | Agent 副标题补齐归属人；点真人与 Agent 均原地弹统一名片（保留 `swallowBackdropClick`） |
| 群聊 `@` 候选列表（`mention-picker.tsx` / iOS `ConversationView` & `ThreadView`） | Web 展示 `@{c.user_id}` 内部 ID；iOS 硬编码 `"Agent"`/`"助手"`/`"真人"` | 提升多人多 Agent 群的辨认效率 | 双端统一展示真人 `@username` 与 Agent 归属人 |
| 任务负责人芯片（`task-wait.tsx` / `task-detail-drawer.tsx` / `conversation-tasks-panel.tsx`） | 真人弹无操作的 `ActorProfilePopover`；单会话 Agent 误弹 `AgentActivityPopover` 触发接口失败；`/tasks` 独立页缺联系人加载 | 让任务流与聊天身份能力一致且不误关抽屉 | 统一复用 `IdentityCardPopover`（`data-identity-card="true"`）、共用 `["contacts", selfUserId]` 查询并支持直达私聊 |

### 原型对齐契约

| 原型区域 / 状态 | 对齐级别 | 产品入口 | 必验 viewport / 状态 | 下游验收投影 |
|---|---|---|---|---|
| 统一身份名片（真人/本人/他人 PA/无签名普通 Agent/全局 Agent 运行中·离线·Work 失败·已停用） | `must-match` | 聊天消息头像、正文 `@mention` 芯片、单聊顶栏、群成员、任务负责人 | 桌面 1280px 锚定浮层 & 手机 390px 底部抽屉；发消息成功与失败重试 | M1 `[reviewer]` #1、`[worker]` #1 |
| 桌面悬停发送者名字 `@` 与手机长按头像 `@`（真人和 Agent 统一） | `must-match` | 群聊主时间线与群话题消息 | 桌面 1280px 悬停/点击 & 手机 390px 长按 450ms（保留键盘可达性）；单聊/观察/本人不触发 | M1 `[reviewer]` #2、`[worker]` #1 |
| 单聊顶栏对称与隐藏冗余「发消息」 | `must-match` | 真人单聊、全局 Agent 单聊、他人公开 PA 单聊、双头像观察会话 | 桌面 1280px & 手机 390px | M1 `[reviewer]` #3、`[worker]` #1 |
| 群设置成员列表归属副标题与原地弹名片 | `must-match` | 群聊顶栏成员数 → 群设置抽屉 | 桌面 1280px 右侧抽屉 & 手机 390px 全屏抽屉 | M1 `[reviewer]` #4、`[worker]` #1 |
| `@` 候选列表可读副信息 & 任务负责人统一名片 | `must-match` | 群聊输入框 `@`、本会话任务栏 & `/tasks` 独立页 | 桌面 1280px | M1 `[reviewer]` #5、`[worker]` #1 |
| iOS 原生 Sheet 视觉细节、长按手势与群成员入口 | `may-adapt` | iOS `ConversationView`、`ThreadView`、`ChatInfoView`、`ChatContactCard`、`AgentActivityView` | iPhone 模拟器实测：轻点名片、长按 450ms `@` 不触发消息菜单、动态高度无裁切、群成员归属与点击 | M1 `[reviewer]` #6、`[worker]` #3 |
| 左侧主导航、会话过滤条与演示顶栏 | `out-of-scope` | 真实产品保留既有主导航与会话列表行为，不含演示顶栏与橙色标注框 | N/A | N/A |

### 原型走查

- **实际渲染与走查范围**：使用 Playwright 无头 Chromium 渲染 `prototype.html`，覆盖 1280px 桌面（标注开/关、全局 Agent 卡片、悬停名字 `@`、发消息失败与重试、他人 PA 单聊顶栏名片、群设置抽屉原地弹名片、任务栏单会话 Agent 名片、`@` 候选列表）与 390px 手机（长按头像 450ms 直接 `@` 不开名片、轻点头像开底部抽屉）。
- **当前产品对照及代表性截图**（位于 `/Users/czj/.gemini/antigravity-cli/brain/17a63210-8573-4f92-89ac-1d6dc6c3373d/scratch/feat-982-proto-shots/`，审查者可直接打开原图复查）：
  - `01-desktop-global-card-mark-on.png`（1280px，标注开，全局 Agent 统一名片）
  - `02-desktop-global-card-clean.png`（1280px，标注关，卡片位置零偏移、产品区无评审标记）
  - `03-desktop-hover-at-and-draft.png`（1280px，悬停 `Lin Xia` 显示强调色 `@Lin Xia` 并写入草稿）
  - `04-desktop-pa-card-dm-error.png`（1280px，他人公开 PA 名片 + 发消息失败内联提示）
  - `05-desktop-dm-pa-header-card.png`（1280px，他人公开 PA 单聊顶栏打开名片并隐藏冗余「发消息」）
  - `06-desktop-group-settings-card.png`（1280px，群设置抽屉 Agent 归属副标题 + 原地左锚名片零遮挡）
  - `07-desktop-tasks-single-agent.png`（1280px，本会话任务单会话 Agent 负责人名片，无 Work 报错）
  - `08-desktop-mention-picker.png`（1280px，新版 `@` 候选列表展示 `@username` 与 Agent 归属）
  - `09-phone-390-sheet.png`（390px，手机长按头像 `@` 后轻点展开底部名片抽屉）
- **体验判断与修正**：
  1. 初版聚焦输入框出现双层轮廓框 → 移除 `.chat-pane-composer-input:focus-visible` 内框，由外层 `.chat-composer-input:focus-within` 统一呈现；
  2. 初版桌面卡片相对 `#stage` 计算右偏 84px 遮挡右抽屉 → 改为相对 `.card-layer` 定位，且顶栏锚定正下方；
  3. 初版发消息失败条重复「重试」按钮 → 精简为纯错误提示行，直接点击主按钮重试；
  4. R1 审查指出 PA 单聊顶栏副标题及手机键盘可达性 → 修订 `prototype.html` 使 PA/无签名普通 Agent 单聊顶栏仅显示标题（不违背 PA 无签名约束），并保留键盘 `Enter`/`Space` 打开名片路径。
- **未验证项**：无（Web 原型全部 9 张代表性截图均已渲染并肉眼复核；iOS 原生交互在 M1 实施后于真实 iPhone 模拟器实测验证）。

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 组 1 · 代码与契约审查 | Web 与 iOS 实现是否完整兑现 `spec.md` 与 `design.md`、旧三套弹层已清除、无权限越界（`external:`/失权/停用/PA 私有 Work/单人精简态）、任务抽屉无误关、测试覆盖充分、delta-spec 准确无回归 | `change-code-review`（Gate 4） | 审查最终 diff、Web Vitest 套件与前端构建、iOS `./src/IM/ios/scripts/build.sh unit-test` 结果及 delta-spec 对账 |
| 组 2 · Web 与 iOS 真实体验及旅程审查 | Web 桌面 1280px & 手机 390px（群聊/话题统一名片、归属直达、悬停名字 `@`、长按头像 `@`、单聊顶栏、群成员原地名片、`@` 候选、`/tasks` 独立页与本会话任务负责人）与 iOS 原生模拟器（长按头像 `@` 不触发消息菜单、轻点统一 Sheet 与动态高度贴合、全局 Agent 发消息与归属、群成员加载与点击、`@` 候选可读副标题）是否自明协调、交互无阻断 | `frontend-experience-review` + `product-journey-review`（Gate 4，合并同组共享隔离 `--profile daily` 栈与模拟器现场） | 共享运行中的 worktree `--profile daily` 真栈：Web 经真实浏览器（1280px + 390px）实测；iOS 经独立 iPhone 模拟器连接本地 IM 实测受影响手势、Sheet 布局与导航 |

**关键旅程录屏**: 在最终受审版本录制 2 条短录屏随最终回复交付给 owner（不写入 PR）：
1. **Web 关键旅程录屏**（桌面 1280px + 手机 390px）：群聊点击真人/全局 Agent/他人 PA/无签名普通 Agent 头像看统一名片与归属、桌面悬停点名字 `@`、手机长按头像 `@`、群设置原地弹名片与任务负责人复用名片；
2. **iOS 模拟器关键旅程录屏**（`xcrun simctl io <UDID> recordVideo`）：群聊轻点头像打开统一 Sheet（含管理人归属与全局 Agent「发消息」）、长按头像 450ms 直接插入 `@` 不触发消息菜单、群成员列表显示归属并点击打开身份 Sheet。

## 契约层增量 (delta-spec)

- **IM Web Chat UX**：`docs/specs/im/web-chat-ux.md` — 增量见 `docs/changes/feat-982-unified-identity-card/specs/im/web-chat-ux.md`（`MODIFIED` `真人手写签名`，`REMOVED` 旧 `Web 聊天可从 Agent 头像查看工作状态` + `ADDED` `Web 聊天可从头像、顶栏、群成员与任务负责人查看统一轻量身份名片`，`ADDED` `群聊按端态提供一步快捷 @ 提及` 与 `群聊 @ 候选列表展示可读身份而非内部 ID`）。
- **IM iOS Client**：`docs/specs/im/ios-client.md` — 增量见 `docs/changes/feat-982-unified-identity-card/specs/im/ios-client.md`（`MODIFIED` `原生 Work 可从当前活动、具体交付与派工关系进入`［完整保留既有 `检查父子执行` Scenario］与 `原生同事与签名`［补管理人归属、单聊隐藏冗余发消息、移除名片「提及」、群聊/话题长按头像 `@`、群成员可点与归属、以及 `@` 候选列表可读副标题］）。
- **IM Auth & Tenancy / Gateway / Node**：`no spec delta`（沿用既有权限矩阵与 `Contact` 字段，不改变后端授权边界或节点协议）。

## 风险与回退

- **风险 1（旧测试断言耦合旧组件/旧 `@ 提及` 按钮与裸 `@{user_id}`）**：`person-popover.test.tsx`、`mention-picker.test.tsx`、`group-settings.test.tsx`、`task-wait.test.tsx`、`message-pane.test.tsx` 及 iOS `ChatContactCard` 相关测试存在旧交互断言。应对：保留全部权限与安全不变量（外部未映射发送者、引用块不嵌套按钮、Escape 不误关话题栏/任务抽屉），同步更新新交互测试并删除废旧组件文件。
- **风险 2（iOS `.contextMenu` 与长按头像冲突、嵌套 Sheet 冲突）**：应对：把消息级 `.contextMenu` 移入 `ChatMessageView` 仅包裹气泡内容区，彻底移出 `senderAvatar`；`ChatInfoView` 成员列表点选后先收起 `showingMembers` 再弹出身份 Sheet，避免 SwiftUI 嵌套 Sheet 丢失或冻结。
- **风险 3（`/tasks` 独立页直达刷新时联系人缓存为空）**：应对：`TaskAssigneePill` 复用同一 `["contacts", selfUserId]` React Query，在独立 `/tasks` 页自动拉取，加载中/不可得时优雅回退只读 `TaskActor` 而不发无效 Work 请求。
- **回退方案**：纯前端与客户端界面层改动，无数据库迁移或协议变更；如需回退直接 revert 本单提交即可无损恢复。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 / 载体 | 停止命令 | 启动 / 构建命令 | 健康检查 |
|---|---|---|---|
| 隔离 Web IM + Gateway 日常栈（worktree） | `./scripts/e2e-down.sh` | `pnpm --dir src/IM/frontend build && ./scripts/e2e-up.sh --profile daily` | `curl -fsS "$(jq -r .im_base_url .e2e-daily.json)/health"` |
| iOS 原生模拟器（独立设备，连隔离 IM） | `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer xcrun simctl shutdown "$NANO_IOS_SIMULATOR_ID"` | `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer NANO_IOS_SIMULATOR_ID="<UDID>" NANO_IOS_BUILD_ROOT="/tmp/nano-ios-feat-982" ./src/IM/ios/scripts/build.sh unit-test` 及 `build` 后 `simctl install` / `simctl launch` | `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer xcrun simctl list devices booted` |

**Review 驱动方式**：
1. Web：在运行中的 worktree `--profile daily` 栈（`.e2e-daily.json`）上用真实浏览器分别于 `1280x860` 与 `390x844` 视口走查群聊/话题、单聊顶栏、群设置、`@` 候选、本会话任务栏与独立 `/tasks` 页；
2. iOS：在同一本机 `Xcode 26.4.1`（`/Applications/Xcode.app/Contents/Developer`）下运行 `build.sh unit-test`，并在独立 iPhone 模拟器安装运行 `NanoIM.app` 连接该隔离本地 IM，实测长按头像 `@`（确认不触发消息菜单）、轻点统一 Sheet 与动态高度、群成员归属与点击、`@` 候选副标题。

**验收前置**：无仓库外外部账号或收费凭据需求；本机已核实安装 `Xcode 26.4.1`（`/Applications/Xcode.app/Contents/Developer`），隔离栈由 `--profile daily` 本地自建多成员与多助手夹具。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1-unified-identity-card` | 统一身份名片、快捷 @ 与 Web/iOS 全触点对齐 | 无 | P1 | `src/IM/frontend/src/features/chat/`（新建 `identity-card-popover.tsx`/CSS 并删除旧三套弹层、`message-pane.tsx`、`thread-column.tsx`、`chat-workspace-page.tsx`、`group-settings.tsx`、`mention-picker.tsx`、`chat-types.ts`）、`src/IM/frontend/src/features/tasks/`（`task-wait.tsx`、`task-detail-drawer.tsx`、`conversation-tasks-panel.tsx`）、`src/IM/frontend/src/i18n/`、`src/IM/ios/NanoIM/Features/Chat/`（`ChatContactCard.swift`、`ChatWorkNavigation.swift`、`ChatMessageView.swift`、`ConversationView.swift`、`ThreadView.swift`、`ChatInfoView.swift`）、`src/IM/ios/NanoIM/Features/Agents/AgentActivityView.swift`、对应测试与 `docs/specs/im/` | `[reviewer]` 1. 聊天消息头像、正文 `@mention`、单聊顶栏、群成员与任务负责人（含 `/tasks` 独立页与任务抽屉）统一打开轻量身份名片：呈现头像、名称、Agent 管理人归属（可进主页，单人精简态守边界）、可选签名、全局 Agent 内联工作状态及按权限显示的「发消息」/「工作记录」/「账号资料」，无裸 ID、无名片内「`@ 提及`」按钮、无死头像，外部未映射/已停用/失权/`work_record_deleted` 均守边界且模态任务抽屉不误关；2. 群聊/话题桌面悬停名字显 `@名字` 点击插入、手机 390px 长按头像 450ms 插入且保留键盘可达性（真人和 Agent 统一，单聊/观察/本人不触发）；3. 真人单聊顶栏头像+标题直达主页，Agent 单聊顶栏（PA 与无签名普通 Agent 仅标题）弹名片并隐藏冗余「发消息」；4. 群设置 Agent 带归属副标题且点任意成员原地弹名片不跳离；5. Web 与 iOS `@` 候选列表均展示可读 `@username`/归属人；6. iOS 原生模拟器实测通过：轻点头像开统一 Sheet（含管理人归属、全局 Agent「发消息」、单聊隐藏冗余「发消息」、本人态/他人 PA/404 只读降级、无「提及」按钮、动态高度无裁切）、长按头像 450ms 直接 `@` 不触发消息菜单、群成员带归属且可点开名片。<br>`[worker]` 1. Web Vitest 覆盖统一名片全身份/边界（含 `external:`、停用、失权、`work_record_deleted`、发消息失败重试、桌面悬停 `@`、手机长按 `@`、顶栏、群成员、`@` 候选、`/tasks` 独立页与任务抽屉 Escape/外部点击守卫）且 `pnpm --dir src/IM/frontend test` 与 `build` 通过；2. 隔离 `--profile daily` 真栈 Web 1280px/390px 实测截图与关键旅程录屏交付并完成原型对照；3. iOS `./src/IM/ios/scripts/build.sh unit-test` 通过并在独立 iPhone 模拟器完成手势、Sheet 布局与群成员实测及录屏。 |
