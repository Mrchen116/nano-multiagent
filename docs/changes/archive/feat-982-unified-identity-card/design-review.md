# Design Review: feat-982-unified-identity-card

## Round 1

### Metadata

- **Reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer` + `frontend-experience-review` design mode, conversation `49bdec66-e16b-49c0-8016-3e5a89330792`)
- **Target**:
  - `docs/changes/feat-982-unified-identity-card/spec.md`
  - `docs/changes/feat-982-unified-identity-card/design.md`
  - `docs/changes/feat-982-unified-identity-card/prototype.html`
  - `docs/changes/feat-982-unified-identity-card/specs/im/web-chat-ux.md`
  - `docs/changes/feat-982-unified-identity-card/specs/im/ios-client.md`
  - `docs/changes/feat-982-unified-identity-card/M1-unified-identity-card/.gitkeep`
- **review_mode**: `full`
- **mode_reason**: R1 首次独立设计审查，无历史审查轮次，全量核对现状断言、关键决策、用户约束、架构边界、原型、五端对齐矩阵、审查与录屏安排、delta-spec 与 milestone。
- **started_at**: `2026-12-15T00:59:07+09:00`
- **completed_at**: `2026-12-15T01:12:00+09:00`
- **duration**: `12m 53s`

### Verdict

**Issues Found** — `4 CRITICAL` / `3 WARNING` / `4 Recommendations`

---

### Coverage 与证据

#### 1. 现状断言与实际装配入口核实

对照真实代码核查了 `design.md` 的全部现状判断：

- **共享契约（核实成立）**：`packages/product-contracts/src/im-contacts.ts`（L7-17）中 `Contact` 确实已完整返回 `user_id`、`display_name`、`username`、`agent_id`、`role`、`lifecycle_disabled`、`avatar_variant`、`avatar_version`、`owner_id`、`owner_user_id`、`owner_display_name`、`node_name`、`status`、`work_mode`、`collaboration_scope`、`health`、`signature`，无需新增服务端接口或变更契约。
- **Web 现状与痛点（基本成立，存在装配遗漏）**：
  - `person-popover.tsx`、`actor-profile-popover.tsx`、`agent-activity-popover.tsx` 确实三套分裂；
  - `message-pane.tsx`（L1147-1175、L1177-1182、L1303-1315）确实导致无签名普通 Agent 与他人公开 PA 不可点、真人单聊顶栏头像无响应、Agent 单聊桌面顶栏标题无响应；
  - `group-settings.tsx`（L309-327、L358-365）确实点 Agent 直接跳离且无归属副标题；
  - `mention-picker.tsx`（L128）确实显示裸 `@{c.user_id}`；
  - `task-wait.tsx`（L308-379）确实真人弹无操作的 `ActorProfilePopover`、Agent 无论模式一律弹 `AgentActivityPopover`；
  - **但核实到遗漏的关键装配点**：`task-detail-drawer.tsx`（L52-54、L98-108、L222-227）硬编码依赖 `.chat-agent-activity` 防止 Radix `Dialog` 误关，且 `task-graphs-page.tsx` / `conversation-tasks-panel.tsx` 均未加载 `["contacts", selfUserId]`；`thread-column.tsx`（L193）独立渲染发送者名字且未接快捷 `@`（见 `R1-C3`、`R1-W1`）。
- **iOS 现状与痛点（存在两处关键现状误判）**：
  - `ChatContactCard.swift`（L24-52）确实含「提及」按钮、缺归属、未按单聊隐藏「发消息」；`AgentActivityView.swift`（L84-180）确实缺归属与「发消息」；`ThreadView.swift`（L400-405）确实未传 `openCard`；
  - **但核实到两处高风险现状误判**：
    1. `ConversationView.swift`（L924）与 `ThreadView.swift`（L409）将 `.contextMenu { messageActions(message) }` 挂在包裹 `ChatMessageView`（含头像）的外层 `VStack` 上，会直接劫持长按头像手势（见 `R1-C2`）；
    2. `ChatInfoView.swift`（L11-12、L203-235、L334-343）的 `directory`（`contacts`）仅在打开 `addingMembers` Sheet 时才加载，直接进群详情/群成员列表时为空，与 `design.md` L150 的“从已加载 `contacts` 匹配”不符（见 `R1-C2`）。

#### 2. 架构判断（职责归属、依赖方向与复用）

- **包边界与依赖方向（合规）**：全部改动位于 `src/IM/frontend/src/` 与 `src/IM/ios/NanoIM/`，不新增后端业务接口，不跨包引用 DSH 或修改 `docs/specs/im/auth-tenancy.md` 权限矩阵，符合 `AGENTS.md` 与 `SPEC.md`。
- **职责归属与复用对比（方向正确）**：
  - Web 端收敛为纯函数解析器 `IdentitySubject` + 单一 `IdentityCardPopover`，复用 `bindAnchoredPopover`、`["contacts", selfUserId]`、`workReads.activity` / `subscribeUserStream` 与 `openDirectChatWithContact`，相比在三套旧弹层打补丁显著降低维护与视觉漂移成本；建议彻底移除三套旧组件而非保留薄兼容导出（见 `R1-R1`）。
  - iOS 端保留 `ChatContactCard` 与带动态高度（`AgentActivityPresentation.fittedSizing`）的 `AgentActivityView` 两个呈现体并补齐归属/发消息/权限边界，属于合理的渐进复用；但需同步补齐 `ChatContactCard` 的 `isSelf`、他人公开 PA 与失权只读分支（见 `R1-W1`），并解决 `ChatInfoView` 联系人加载与 `.contextMenu` 手势作用域问题（见 `R1-C2`）。
- **随包内置 Skill / Context 影响**：不涉及模型工具、配置项、Feature 或 Prompt/Skill 决策逻辑变化，无需 `agent-context-review` 与内置 Skill 同步。

#### 3. 需求覆盖、关键决策与用户约束

- 用户原话需求（全身份统一名片、补齐 Agent 归属与「发消息」、移除名片内「`@ 提及`」按钮、桌面悬停点名字 `@`、手机/iOS 长按头像 `@`、收敛顶栏/群成员/`@` 候选/任务负责人）主干覆盖完整。
- 已发现的未收口缺口集中在：任务详情抽屉与 `/tasks` 独立页装配（`R1-C3`）、iOS 手势与群成员数据加载（`R1-C2`）、iOS `@` 候选列表与 `spec.md` 不一致（`R1-W2`）、边界态与单人精简态细节（`R1-W1`）。

#### 4. 原型评估（`prototype.html` 对照 5 项标准 + 前端体验设计模式）

1. **决策明确（通过）**：顶部深色 `.proto-doc`（L1400-1428）用用户语言清晰列出 5 项待判断决策、静态背景范围、演示控件含义与不在范围内内容（iOS 原生、后端权限等），不读 `design.md` 即可直接判断。
2. **环境真实（有条件通过，存在一处口径未文档化）**：准确复用 Crewden `global.css` token、`AppShell`、侧栏、聊天面板、右抽屉与日常中文密度。但 `prototype.html` L2057 在 `direct-agent` 顶栏无签名时以 `actorSubtitle(peer, false)` 填充 `.chat-pane-signature`（如他人 PA 顶栏显示归属），该呈现未在 `design.md` 明确写定且需与既有“PA 不显示签名”约定区分口径（见 `R1-W3`）。
3. **变化可辨（通过）**：深色外层顶栏 + 橙色虚线框（`.is-new`）+「标出本次新增」开关（`#demoMarkNew`，L1891-1896），关闭后产品区不留评审标注且不重置已打开名片、抽屉或草稿，不挤动布局。
4. **交互完整（总体良好，局部注意点）**：四场景核心交互均可走通，桌面发送者名字悬停 `@` 通过 `width: 0 -> 12px` 平滑过渡避免周围跳动，手机 390px 长按 450ms（`>6px` 移动取消）插入 `@` 不开名片，发消息失败与 Work 失败均可原地重试，卡片操作权重（去除冗余重试按钮）与单层输入焦点环清晰合理。注意点：手机模式下 `bindLongPressAvatar`（L2198-2206）未绑定 `click`，键盘 Enter/Space 无法打开名片（生产 React 实现须保留键盘可达性，见 `R1-W3`）。
5. **场景可控（通过）**：`原型导航`（4 个场景页签）与 `仅演示` 顶栏清晰分离，提供双视口切换、全局助手 5 态、发消息失败模拟、`@` 候选展开与重置。
6. **原型走查证据缺口（WARNING）**：`design.md` L202 仅称 9 张截图保存在“本机会话 scratch 目录”，未给出审查者可定位打开的原图路径与对应场景清单（见 `R1-W3`）。（注：本轮审阅环境受限于只读静态核查且作者未提供原图路径，未直接打开该 9 张实测截图，仅完整审读了 `prototype.html` 源码、CSS 响应式容器规则与交互脚本逻辑。）

#### 5. 五端对齐矩阵、审查安排、Runbook 与关键旅程录屏

- **五端对齐矩阵**：`design.md` L155-161 精确覆盖 `Web` (`native-sync`)、`Desktop (macOS)` (`shared`)、`Desktop (Windows)` (`shared`)、`iOS` (`native-sync`)、`Node (macOS / Windows / Linux)` (`platform-exempt`)，符合 `docs/development/change-workflow.md` 与 `scripts/docs_check.py` 格式约束；计划修改文件未触及 `scripts/ci_change_scope.py` 的 `JOURNEYS` 列表。
- **审查安排、Runbook 与录屏计划（存在阻断缺口）**：
  - Web 端安排合理：组 1（`change-code-review`）+ 组 2（`frontend-experience-review` + `product-journey-review` 合并同组共享 `--profile daily` 隔离栈）+ 1 条桌面 1280px/窄屏 390px 关键旅程录屏，与可见影响相称；
  - **但 iOS 端存在严重降级**：本单 iOS 明确涉及**原生手势**、**原生 Sheet 动态布局**与**原生导航**，按 `docs/development/frontend-experience.md` L14 须在 iOS 真实客户端（模拟器）实测并按 `journey-recording.md` L64-72 规划录屏，而 `design.md` 的审查安排将 iOS 仅放在组 1（编译+单测）、Runbook 完全缺失 iOS 模拟器验收入口与环境前置确认（见 `R1-C4`）。

#### 6. Delta-Spec 锚定与 Milestone 骨架

- `M1-unified-identity-card/.gitkeep` 已按骨架约定建立（空文件）；单 milestone 串行范围无并行冲突，但 M1 `范围` 缺少 `src/IM/frontend/src/features/tasks/task-detail-drawer.tsx`（见 `R1-C3`）。
- 两份 delta-spec（`specs/im/web-chat-ux.md` 与 `specs/im/ios-client.md`）分别存在 `MODIFIED` 标题失锚与既有 Scenario 遗漏（见 `R1-C1`）。

---

### 历史问题闭环

N/A（Round 1 首次审查）。

---

### Issues

#### CRITICAL

- **`R1-C1` · Delta-spec 存在 `MODIFIED` 标题失锚与既有 Scenario 静默丢失**
  - **位置**：`docs/changes/feat-982-unified-identity-card/specs/im/web-chat-ux.md` L10（及 `design.md` L220）；`docs/changes/feat-982-unified-identity-card/specs/im/ios-client.md` L5-11。
  - **证据**：
    1. `docs/specs/im/web-chat-ux.md` L905 现行标题为 `### Requirement: Web 聊天可从 Agent 头像查看工作状态`，不包含 `### Requirement: Web 聊天可从头像、顶栏、群成员与任务负责人查看统一轻量身份名片`。按 `CONTRIBUTING.md` 归并规则，`MODIFIED` 只能替换 canonical 中的同名条目；若更改 Requirement 名称，须使用 `REMOVED` 移除原名 + `ADDED` 新增新名（或在 `MODIFIED` 中沿用原名）。
    2. `docs/specs/im/ios-client.md` L333-346 中 `### Requirement: 原生 Work 可从当前活动、具体交付与派工关系进入` 包含两个 Scenario：`#### Scenario: 查看活动与追溯回复`（L335）与 `#### Scenario: 检查父子执行`（L343-345）。`specs/im/ios-client.md` L5-11 的 `MODIFIED` 条目省略了仍适用的 `#### Scenario: 检查父子执行`，按整条替换规则归并会将其静默删除。
  - **未修后果**：收尾归并 canonical spec 时发生锚点失配或意外删除既有 `检查父子执行` 长期契约。

- **`R1-C2` · iOS 外层 `.contextMenu` 拦截长按头像 `@` 手势，且 `ChatInfoView` 联系人未加载**
  - **位置**：`design.md` §接口与数据流 L146-151、§风险与回退 L227；对照 `src/IM/ios/NanoIM/Features/Chat/ConversationView.swift` L912-926、`src/IM/ios/NanoIM/Features/Chat/ThreadView.swift` L394-412、`src/IM/ios/NanoIM/Features/Chat/ChatInfoView.swift` L11-12/L203-235/L334-343。
  - **证据**：
    1. `ConversationView.swift` L924 与 `ThreadView.swift` L409 将 `.contextMenu { messageActions(message) }` 附在包裹整个 `ChatMessageView`（含 `senderAvatar`）的外层 `VStack` 上。仅按 `design.md` L148/L227 在头像视图加 `LongPressGesture` / `SimultaneousGesture`，无法阻止外层 `UIContextMenuInteraction` 在长按头像时抢占并弹出消息菜单；须明确将消息级 `.contextMenu` 收窄到消息气泡/正文区域（不再包裹 `senderAvatar`），并确保轻点与长按互斥（不因松手同时触发打开名片）。
    2. `ChatInfoView.swift` L11-12 声明的 `directory`（`contacts`）仅在 `.sheet(isPresented: $addingMembers)` 内通过 `.contactDirectory(directory, ...)` 加载（L234），`load()`（L334-343）并不加载联系人。用户直接进入群详情或「群成员」Sheet（`$showingMembers`）时 `contacts` 恒为空，无法按 `design.md` L150 匹配 `owner_display_name`、工作模式或可看 Work 资格；同时 `ChatInfoView` 尚未挂载身份 Sheet / `ChatWorkDestinations`，且需明确在 `showingMembers` Sheet 内点击成员行及群详情横向 `membersPreview`（L323-328）时的呈现层级（避免 SwiftUI 嵌套冲突 `.sheet`）。
  - **未修后果**：iOS 核心交互“长按头像 `@`”会被消息上下文菜单劫持而失效；群详情成员列表 Agent 归属副标题为空且点击无法正确路由到 `AgentActivityView` / `ChatContactCard`。

- **`R1-C3` · Web `TaskAssigneePill` 在 `TaskDetailDrawer` 及独立 `/tasks` 页的装配闭环缺失**
  - **位置**：`design.md` §现状分析 L16、§关键决策 L98、§接口与数据流 L129、§风险与回退 L228、§Milestones L249；对照 `src/IM/frontend/src/features/tasks/task-detail-drawer.tsx` L52-54/L98-108/L222-227/L334-341、`src/IM/frontend/src/features/tasks/task-wait.tsx` L267-380、`src/IM/frontend/src/features/tasks/task-graphs-page.tsx`。
  - **证据**：
    1. `task-detail-drawer.tsx` L52-54 (`isAgentPopoverEvent`) 与 L98-108（`onEscapeKeyDown` / `onPointerDownOutside` / `onInteractOutside`）硬编码检测 `.chat-agent-activity`，防止模态任务详情抽屉在操作浮层时被误关。`design.md` 与 M1 范围只列了 `task-wait.tsx`，未将 `task-detail-drawer.tsx` 纳入改动范围或约定浮层统一容器标识（如统一 class / `data-identity-popover`）。
    2. `task-graphs-page.tsx` 与 `conversation-tasks-panel.tsx` 均未挂载 `["contacts", selfUserId]` 查询。`design.md` L228 仅写“复用缓存、未命中回退 `TaskActor`”，当用户直接刷新或深链访问 `/tasks` 时缓存必然为空，所有任务负责人名片均无法取得 `Contact`，导致归属人、工作模式判定与「发消息」按钮全部失效（需在 `TaskAssigneePill` 打开或所在页复用同一 `useQuery(["contacts", selfUserId], listContacts)` 拉取）。
    3. `design.md` L98 要求任务详情名片显示「发消息」，L129 定义 `canMessage` 依赖 `Boolean(onStartDirectChat)`，但 `TaskAssigneePill` 当前无该回调也未定义在 `inRouter` 下经 `createConversation` + `navigate` 打开 1:1 私聊的接线；同时 `task-detail-drawer.tsx` L222-227 仅针对 `pa_` 的旧 `canConfigureAgent` 启发式也需收口为由 `IdentitySubject` 基于 `contact` 的管理人关系判定。
  - **未修后果**：在模态任务抽屉内点击名片或按 `Escape` 会连带关闭整个任务详情；直达 `/tasks` 时任务负责人名片退化为无归属、无「发消息」、无法判定全局 Agent 的残缺卡片。

- **`R1-C4` · 审查安排、Runbook 与录屏计划漏掉 iOS 真实客户端（模拟器）验证并将手势/布局降级为单测**
  - **位置**：`design.md` §五端对齐矩阵 L160、§本次审查安排 L209-216、§Runbook for Reviewer L235-243、§Milestones L249。
  - **证据**：
    - 本单 iOS 为 `native-sync`，改动明确触及原生**手势**（长按头像 450ms `@` + 触觉反馈 + 与消息 `.contextMenu` / 滚动隔离）、原生**布局**（`AgentActivityView` 新增归属行与「发消息」按钮后保持 `fittedSizing` 动态贴合不裁切）与原生**导航**（`ChatInfoView` 成员打开身份 Sheet、归属人跳 `PersonProfileView`）。
    - 依据 `docs/development/frontend-experience.md` L14 & L29 与 `change-design-reviewer` 审查红线：涉及原生布局、导航、手势须在 iOS 真实客户端（模拟器）实测受影响流程，并在 Gate 2 前落实必验环境可用性，不得把审查证据降级为仅编译/单测或预先软豁免“若模拟器受限则记录限制”。
    - 当前 `design.md` 的 §本次审查安排 组 2（`frontend-experience-review` + `product-journey-review`）仅列 Web 端，`Runbook for Reviewer` 完全缺失 iOS 模拟器构建/运行/验收驱动命令，关键旅程录屏计划（L216）也未按 `docs/development/journey-recording.md` L64-72 覆盖 iOS 模拟器录屏。
  - **未修后果**：iOS 原生手势冲突、Sheet 动态高度裁切和嵌套 Sheet 交互问题无法在 Gate 4 被真实画面与操作拦截，且按 `frontend-experience-review` 规则将在 Gate 4 触发 `Blocked (Inconclusive)` 阻断。

---

#### WARNING

- **`R1-W1` · 若干身份边界态与接线细节在 `design.md` 中未收口**
  - **位置**：`design.md` §接口与数据流 L119-145；对照 `spec.md` L51-64 与 `message-pane.tsx` L1012-1019/L1123-1175、`thread-column.tsx` L193、`ChatContactCard.swift` L24-52/L68-75、`ConversationView.swift` L40-51、`router.tsx` L104。
  - **证据**：
    1. **外部未映射发送者与失权/已删除/停用区分**：`design.md` L119-130 未明确 `avatar_id` 以 `external:` 开头时是头像不可点还是弹出只读外部身份卡，也未定义 `actor.is_deleted`、`contact.lifecycle_disabled` 与 `contact == null`（失权或不在通讯录）各自的只读提示与按钮策略；`showWork`（L128）遗漏了现行代码 `message-pane.tsx` L1147 的 `!message.work_record_deleted` 判断。
    2. **Web 正文 `@mention` 芯片与 `ThreadColumn` 接线**：现行 `message-pane.tsx` L1016-1019 & L2389-2417 将正文 `@mention` 拆成仅真人非本人（`interactiveMentionIds`）与 Agent 两条路径，且 `thread-column.tsx` L193 自行渲染 `<strong>{name}</strong>`；需明确正文 `@mention` 统一路由到 `IdentityCardPopover`（覆盖本人与全部 Agent、保留 `unknown` 非交互），以及 `ThreadColumn` 接收桌面发送者名字快捷 `@` 与绑定 `openThreadId` 的手机长按头像回调。
    3. **iOS `ChatContactCard` 缺少 `isSelf`、他人公开 PA 主页边界与 404 只读降级**：现行 `ChatContactCard.swift` L27-52 对所有 `contact` 均展示「发消息」与「查看主页」（含他人公开 PA 跳 `AgentProfileView`），且拉取 `contact(userID:)` 失败（如已删除/失权 404）直接显示重试错误页而非只读身份信息。群成员列表点击**本人**或**他人公开 PA**时，需与 Web 口径对齐（本人标「我」并进 `SettingsAccountView`、不显示「发消息」；他人公开 PA 不强跳管理/资料页；失权/已删降级只读展示）。同时需明确 `ConversationView.swift` L43（`write_blocked_reason == nil`）在只读历史 Agent 私聊顶栏是否允许点击查看只读名片。
    4. **Web 单人精简态（`isSoloPersonalOnly`）**：`router.tsx` L104 对 `/people/:userId` 施加 `SoloHiddenTeamRoute`，`ownerLink` 与非本人 `profileHref` 需与 iOS `teamDiscoveryEnabled` 一致受此约束。
  - **未修后果**：实施阶段容易在外部发送者、群成员本人行、他人公开 PA、历史只读私聊与单人模式中出现越权链接、错误按钮或回归旧测试。

- **`R1-W2` · iOS 群聊/话题 `@` 候选列表未纳入同步，与 `spec.md` 验收标准存在落差**
  - **位置**：`spec.md` L103-105、`design.md` §接口与数据流 L137-151、`specs/im/ios-client.md`；对照 `src/IM/ios/NanoIM/Features/Chat/ConversationView.swift` L829、`src/IM/ios/NanoIM/Features/Chat/ThreadView.swift` L528。
  - **证据**：`spec.md` L103-105 要求群聊和群话题 `@` 候选列表展示真人 `@username` 与 Agent 归属/角色（如「林夏的个人助手」「由林夏管理」）。现行 iOS `ConversationView.swift` L829 硬编码显示 `"Agent"` / `"真人"`，`ThreadView.swift` L528 硬编码显示 `"助手"` / `"真人"`（两处文案本身也不统一且均无归属人或 `@username`）。`design.md` 仅改造了 Web `MentionPicker`，对 iOS 端既未同步也未说明边界豁免。
  - **未修后果**：iOS 用户在多 Agent 群聊输入 `@` 时仍无法按归属人区分不同同事的助手，与 `spec.md` 验收标准不一致。

- **`R1-W3` · 原型走查缺少可复查原图定位，且单聊顶栏副标题与键盘可达性存在未文档化分叉**
  - **位置**：`design.md` §前端原型 L182, L202、`prototype.html` L2055-2065, L2198-2206。
  - **证据**：
    1. `design.md` L202 仅描述“已将 9 张实测截图保存于本机会话 scratch 目录”，未按 `prototype-and-runbook.md` L91 与 `docs/development/evidence.md` 给出可定位打开的纯文本路径及截图清单，导致独立审查者无法复查原图。
    2. `prototype.html` L2057 在 `direct-agent` 单聊顶栏无签名时以 `actorSubtitle(peer, false)` 渲染副标题（如他人 PA 顶栏第二行展示 `Lin Xia的个人助手`），而 `design.md` 与 `specs/im/web-chat-ux.md` 未记录该顶栏副标题规则（需显式决定是否采用并写明与既有“PA 不显示签名”规则的区分，避免原型 `must-match` 与文档/旧测试冲突）。
    3. `prototype.html` L2198-2206 手机模式下仅用 `pointer*` 事件替代了 `onclick`，导致键盘 Enter/Space 无法触发可提及头像打开名片；`design.md` 应明确保留生产 React `useLongPress` 的键盘 `onClick` 可达性（仅抑制刚完成长按后的合成点击）。
  - **未修后果**：原型证据不可复查；实施时在 Agent 单聊顶栏副标题及窄屏键盘可达性上可能出现与原型或既有契约的偏差。

---

### Recommendations

- **`R1-R1` · M1 彻底删除旧三套弹层组件，不保留薄兼容导出**：`PersonPopover`、`ActorProfilePopover`、`AgentActivityPopover` 的全部产品调用点均在本次改造范围内（`message-pane.tsx`、`chat-workspace-page.tsx`、`task-wait.tsx`），直接迁移单测并删除旧文件与旧 CSS 可避免未来误用旧组件导致双轨回潮。
- **`R1-R2` · Web 话题栏 `insertMention` 复用已有 `threadInputRef`**：`message-pane.tsx` L372 已持有并透传 `threadInputRef` 给 `ThreadColumn`（L1655），泛化 `insertMention` 时建议直接聚焦 `threadInputRef.current`，替代现有 L453 的 `document.querySelector(".chat-thread-column textarea")`。
- **`R1-R3` · `IdentityCardPopover` 保留 `swallowBackdropClick` 防穿透**：`person-popover.tsx` L26-38 拦截了 `.group-settings-scrim` / `.chat-modal-backdrop` 上的外部点击，确保点空白处关闭名片时不会连带关闭底层群设置抽屉；建议在统一名片中明确保留该行为并配回归测试。
- **`R1-R4` · 原型演示分支可补充 `catching_up` 与外部只读发送者示例**：现有原型 5 态已覆盖主要视觉决策；若后续修订原型，可顺手补充 Work 同步中或已删除/外部发送者的轻量示例以校验微文案密度。

---

### Author Resolutions (Round 1)

- **`R1-C1` · `accepted`**：
  - `specs/im/web-chat-ux.md` 改为 `REMOVED` 原 canonical 标题 `Web 聊天可从 Agent 头像查看工作状态` + `ADDED` 新标题 `Web 聊天可从头像、顶栏、群成员与任务负责人查看统一轻量身份名片`，锚点与 `docs/specs/im/web-chat-ux.md` 精确对齐。
  - `specs/im/ios-client.md` 在 `MODIFIED` `原生 Work 可从当前活动、具体交付与派工关系进入` 中完整保留既有 `#### Scenario: 检查父子执行`。
- **`R1-C2` · `accepted`**：
  - `design.md` §接口与数据流明确将 `ConversationView.swift` / `ThreadView.swift` 的消息级 `.contextMenu` 移入 `ChatMessageView` 仅包裹气泡内容区（不再包裹 `senderAvatar`），彻底消除手势劫持。
  - `design.md` 明确 `ChatInfoView` 在加载阶段即加载 `directory`（`contacts`），并在 `showingMembers` 点成员时先收起 `showingMembers` 再弹出身份 Sheet，规避嵌套 `.sheet` 冲突。
- **`R1-C3` · `accepted`**：
  - 将 `task-detail-drawer.tsx` 与 `conversation-tasks-panel.tsx` 纳入 `design.md` 与 M1 范围，约定统一容器属性 `[data-identity-card="true"]` 保护模态抽屉不被误关；`TaskAssigneePill` 复用 `["contacts", selfUserId]` 查询确保独立 `/tasks` 页自动加载，并内置 `inRouter` 私聊导航接线、去除 `pa_`-only 启发式。
- **`R1-C4` · `accepted`**：
  - 已核实本机 `Xcode 26.4.1`（`/Applications/Xcode.app/Contents/Developer`）可用；在 `design.md` §五端对齐矩阵、§本次审查安排（组 2）、§Runbook for Reviewer、§关键旅程录屏 与 §Milestones 中完整补齐 iOS 模拟器构建/单测/实测命令与模拟器录屏计划。
- **`R1-W1` · `accepted`**：
  - 在 `design.md` §接口与数据流逐一收口 `external:` 未映射发送者（非交互）、`lifecycle_disabled`、`is_deleted`/`contact == null` 只读降级、`!message.work_record_deleted`、Web 正文 `@mention` 芯片与 `ThreadColumn` 接线、Web `isSoloPersonalOnly` 团队发现守卫，以及 iOS `ChatContactCard` 本人态/他人公开 PA 边界/404 只读降级与只读 Agent 单聊顶栏点击。
- **`R1-W2` · `accepted`**：
  - 将 iOS `ConversationView.swift` 与 `ThreadView.swift` 的 `@` 候选列表同步纳入 `design.md`、`specs/im/ios-client.md` 与 M1 退出标准，统一展示真人 `@username` 与 Agent 归属副标题。
- **`R1-W3` · `accepted`**：
  - 在 `design.md` §原型走查列出 9 张实测截图的完整绝对路径与逐图清单；修正 `prototype.html` 使 PA/无签名普通 Agent 单聊顶栏仅展示标题（遵守 PA 无签名约束），并修复手机模式 `bindLongPressAvatar` 的 `click` 绑定以保持键盘 `Enter`/`Space` 可达性。
- **`R1-R1` / `R1-R2` / `R1-R3` · `accepted`**：
  - M1 彻底删除旧三套弹层组件、话题 `insertMention` 复用 `threadInputRef.current`、`IdentityCardPopover` 保留 `swallowBackdropClick`；`R1-R4` 为可选润色，暂不扩增原型复杂度。


---

## Round 2

### Metadata

- **Reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer` + `frontend-experience-review` design mode, conversation `49bdec66-e16b-49c0-8016-3e5a89330792`)
- **Target**:
  - `docs/changes/feat-982-unified-identity-card/design.md`
  - `docs/changes/feat-982-unified-identity-card/prototype.html`
  - `docs/changes/feat-982-unified-identity-card/specs/im/web-chat-ux.md`
  - `docs/changes/feat-982-unified-identity-card/specs/im/ios-client.md`
  - 原型实测截图（9 张，位于 `/Users/czj/.gemini/antigravity-cli/brain/17a63210-8573-4f92-89ac-1d6dc6c3373d/scratch/feat-982-proto-shots/`）
- **review_mode**: `delta`
- **mode_reason**: 针对 Round 1 的全部 4 个 CRITICAL、3 个 WARNING 与 3 个采纳的 Recommendation 做了有界修订（聚焦 `design.md`、两份 delta-spec 与 `prototype.html`），核心架构、共享 `Contact` 契约假设、五端对齐矩阵主框架及单 milestone 切分均未推翻；需逐项核实修订面、交叉检查 `conversation-tasks-panel.tsx` 真实代码，并实际逐张审阅更新后的 9 张原型截图，同时对未变主干显式继承 Round 1 结论。
- **started_at**: `2026-12-15T01:26:32+09:00`
- **completed_at**: `2026-12-15T01:28:09+09:00`
- **duration**: `1m 37s`

### Verdict

**Approved** — `0 CRITICAL` / `0 WARNING` / `0 Recommendations`

---

### Coverage 与证据

#### 1. Delta 变更面与新增代码核实

- **Delta-spec 锚点与既有场景核实**：
  - `docs/changes/feat-982-unified-identity-card/specs/im/web-chat-ux.md`（L10-58）：已改用 `## REMOVED Requirements` 精确锚定 canonical `Web 聊天可从 Agent 头像查看工作状态` + `## ADDED Requirements` 引入新标题 `Web 聊天可从头像、顶栏、群成员与任务负责人查看统一轻量身份名片`，并完整保留“byline 不拼节点名 / catching_up / offline 只读 / 查看 Work”等既有保证与 `MODIFIED` `真人手写签名`。
  - `docs/changes/feat-982-unified-identity-card/specs/im/ios-client.md`（L1-26）：`MODIFIED` `原生 Work 可从当前活动、具体交付与派工关系进入` 完整保留既有 `#### Scenario: 检查父子执行`（与 `docs/specs/im/ios-client.md` L343-345 逐字一致），并新增 `@` 候选列表与 `ChatInfoView` / `ChatContactCard` 统一名片约束。
- **Web 任务与抽屉实际代码核实**：
  - 实读 `src/IM/frontend/src/features/tasks/conversation-tasks-panel.tsx`（L129-138），确认 L133 在 Escape 键处理中硬编码检查 `document.querySelector(".chat-agent-activity, .tasks-more-dropdown")`；`design.md`（L16、L141-144、L277）已同时纳入 `task-detail-drawer.tsx` 与 `conversation-tasks-panel.tsx`，统一以 `[data-identity-card="true"]` 替代旧 `.chat-agent-activity` 选择器，并为 `TaskAssigneePill` 补齐 `useQuery(["contacts", selfUserId], listContacts)` 与 `inRouter` 私聊导航接线，去除 `pa_`-only 启发式。
- **iOS 手势与表单链路核实**：
  - `design.md`（L147、L161-164）将消息级 `.contextMenu { messageActions(message) }` 下沉至 `ChatMessageView` 仅包裹气泡内容区（排除 `senderAvatar`），与头像点击/450ms 长按互斥并带轻触觉反馈；`ChatInfoView` 进页即加载 `directory`（`contacts`），并在 `showingMembers` 成员点击时通过 `onDismiss` 先收起成员 Sheet 再弹出身份 Sheet / `AgentActivityView`，无 SwiftUI 嵌套 `.sheet` 冲突。
- **iOS 实机/模拟器验收与录屏核实**：
  - `design.md`（L173、L237-241、L265-271、L277）已记录本机可用 `Xcode 26.4.1`，在审查计划组 2、`Runbook for Reviewer`、关键旅程录屏与 M1 退出标准中完整覆盖 `build.sh unit-test`、iOS 模拟器真实客户端验证及 `xcrun simctl io <UDID> recordVideo` 录屏。
- **原型代码与 9 张 Playwright 实测截图逐张视觉核实**：
  - 核查 `prototype.html`（L2057：`sub = peer.role === 'personal' ? '' : (peer.signature || '')`；L2093-2147：`bindLongPressAvatar` 保留 `click` 监听并以 `suppressClick` / `fired` 防长按穿透，保障键盘 Enter/Space 可达）。
  - 逐张视觉检查 `/Users/czj/.gemini/antigravity-cli/brain/17a63210-8573-4f92-89ac-1d6dc6c3373d/scratch/feat-982-proto-shots/` 下全部 9 张截图：
    - `01-desktop-global-card-mark-on.png` & `02-desktop-global-card-clean.png`：统一名片信息层级清晰、零技术 ID、无冗余 `@ 提及` 按钮；切换设计标注前后布局零抖动。
    - `03-desktop-hover-at-and-draft.png`：桌面头像 hover `@` 浮标清晰、点击后 `@Lin Xia ` 正常写入草稿且仅单焦点环。
    - `04-desktop-pa-card-dm-error.png`：PA 名片展示可点击归属主人链接，无节点名，私聊失败仅呈现单行内联报错（无重复重试按钮）。
    - `05-desktop-dm-pa-header-card.png`：PA 1:1 单聊顶栏仅展示头像与 `Lin 的 PA`（无编造第二行副标题），顶栏名片正确隐藏冗余 `发消息`。
    - `06-desktop-group-settings-card.png`：群设置成员列表展示归属副标题，点击成员在抽屉左侧弹出统一名片不遮挡成员行且 `发消息` 与 `查看 Work` 完整呈现。
    - `07-desktop-tasks-single-agent.png`：任务页负责人名片不误报 Work 错误，在 `单线程` 模式下正确隐藏 `查看 Work`。
    - `08-desktop-mention-picker.png`：`@` 候选列表真人展示 `@username`、Agent 展示归属副标题，无 raw ID。
    - `09-phone-390-sheet.png`：390px 移动端底部抽屉布局清爽、手势提示合理，长按头像插入 `@Lin Xia ` toast 正常显示。

#### 2. 沿用 Round 1 结论（`retained_from: Round 1`）

- 共享契约 `packages/product-contracts/src/im-contacts.ts` 零改动前提与跨包架构红线（PA/IM 不直接 import DSH）——`retained_from: Round 1`（本轮未触及后端/契约或架构边界）。
- 五端对齐矩阵结构、分组验收策略（组 1 代码架构 + 组 2 体验与真实旅程）及单 milestone `M1-unified-identity-card` 切分合理性——`retained_from: Round 1`（本轮仅补齐缺失的 iOS 模拟器验收与 `@` 候选列表条目，主结构未变）。

---

### 历史问题闭环

| ID | 级别 | Round 1 问题摘要 | Author Resolution | Round 2 核实结果 | 状态 |
|---|---|---|---|---|---|
| `R1-C1` | CRITICAL | `web-chat-ux.md` `MODIFIED` 锚点漂移；`ios-client.md` 遗漏既有 `检查父子执行` 场景 | `accepted` | 已核实 `web-chat-ux.md` L10-17 改为 `REMOVED` 原 canonical 标题 + `ADDED` 新标题；`ios-client.md` L13-15 逐字恢复 `#### Scenario: 检查父子执行` | `closed` |
| `R1-C2` | CRITICAL | iOS `.contextMenu` 包裹整行劫持头像长按；`ChatInfoView` 未预载 `directory` 且存在嵌套 `.sheet` 冲突 | `accepted` | 已核实 `design.md` L147 将 `.contextMenu` 下沉至 `ChatMessageView` 仅包裹气泡内容；L162-164 明确进页加载 `directory` 与 `showingMembers` 的 `onDismiss` 串联弹层 | `closed` |
| `R1-C3` | CRITICAL | `TaskDetailDrawer` / `ConversationTasksPanel` 漏改；独立 `/tasks` 页无 contacts 查询与私聊接线；`pa_` 启发式限制 `canConfigureAgent` | `accepted` | 已核实 `design.md` L16、L141-144、L277 纳入两文件、统一 `[data-identity-card="true"]`、在 `TaskAssigneePill` 订阅 `["contacts", selfUserId]` 与 `inRouter` 导航、去掉 `pa_` 启发式 | `closed` |
| `R1-C4` | CRITICAL | iOS 模拟器真实客户端验证与录屏缺失，未核实本机 Xcode 状态 | `accepted` | 已核实 `design.md` L173、L237-241、L265-271、L277 记录本机 `Xcode 26.4.1` 并在 Review Plan 组 2、Runbook、录屏计划与 M1 退出标准补齐 iOS 模拟器构建/单测/实测与录屏 | `closed` |
| `R1-W1` | WARNING | `external:`、禁用/已删除、Web `@mention` 芯片/`ThreadColumn`、`isSoloPersonalOnly`、iOS `ChatContactCard` 边界未完全收口 | `accepted` | 已核实 `design.md` L117-161 逐项明确非交互/只读降级/守卫与接线规则，无未决歧义 | `closed` |
| `R1-W2` | WARNING | iOS `@` 候选列表副标题缺口未纳入范围 | `accepted` | 已核实 `design.md` L110-111、L161、L197、L277 与 `specs/im/ios-client.md` L26 已完整纳入 `ConversationView` / `ThreadView` `@` 候选列表副标题改造 | `closed` |
| `R1-W3` | WARNING | 原型截图路径不可复查；PA 单聊顶栏副标题越界；手机模式键盘 `Enter`/`Space` 不可达 | `accepted` | 已核实 `design.md` L215-224 列出完整绝对路径与 9 图清单；实测全部 9 张截图与 `prototype.html` L2057 / L2093-2147 均已修复并与规范一致 | `closed` |
| `R1-R1` | Recommendation | M1 彻底删除旧三套弹层组件 | `accepted` | `design.md` L12、L38、L277 明确删除旧组件及旧 CSS | `closed` |
| `R1-R2` | Recommendation | Web 话题 `insertMention` 复用 `threadInputRef.current` | `accepted` | `design.md` L136 已采纳 | `closed` |
| `R1-R3` | Recommendation | `IdentityCardPopover` 保留 `swallowBackdropClick` 防穿透 | `accepted` | `design.md` L35、L108 已采纳 | `closed` |
| `R1-R4` | Recommendation | 原型演示分支可补充 `catching_up` 与外部只读示例 | `deferred (optional)` | 非阻断润色项；现有 9 张实测截图已完整覆盖主要视觉与状态决策 | `deferred (non-blocking)` |

---

### Issues

无（`0 CRITICAL` / `0 WARNING`）。

---

### Recommendations

无。
