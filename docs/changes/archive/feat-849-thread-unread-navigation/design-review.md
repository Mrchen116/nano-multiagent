# Design Review Report — feat-849-thread-unread-navigation

## Round 1

### Metadata

- **reviewer_target**: Independent Gate 2 Design Reviewer (`change-design-reviewer`, Antigravity subagent `89b07cda-2787-4fbf-909d-040b596b7ceb`)
- **review_mode**: `full`
- **mode_reason**: Round 1 首次独立设计审查，须全量核查 `spec.md`、`design.md`、3 份 delta-spec、真实产品组装入口与代码现状、数据流闭环、Agent Context 零回归、五端对齐矩阵、前端体验/原型边界、审查编组、Runbook 与 Milestone 退出标准。
- **started_at**: `2026-12-01T18:06:45+09:00`
- **completed_at**: `2026-12-01T18:16:11+09:00`
- **duration**: `9m 26s`

### Verdict

**Issues Found** (`2 CRITICAL / 3 WARNING`)

---

### Coverage 与证据

#### 1. 架构、职责边界与已有能力复用判断

- **架构与包边界（通过）**：改动严格收敛在 `apps/im-server`、`packages/product-contracts`、`src/IM/shared`、`src/IM/frontend` 与 `src/IM/ios`，不触碰 DSH 公开导出、`apps/node` 执行循环或中继协议，符合 `AGENTS.md` / `SPEC.md` 红线。
- **职责归属与复用判断（整体合理，局部存在落点遗漏）**：
  - 后端复用 `thread_follows` + `thread_deliveries` 统一承接群聊与私聊的逐话题未读与撤回回滚，优于在私聊另造基于主时间线水位的临时推导，职责归属 `apps/im-server/src/threads.ts` 正确。
  - 在 `MessageRecords.senderView(message, viewerId)` 按查看者附加 `thread.unread_count`，避免了污染跨用户共享的 `projectMessage()` 及 `work.ts` 的 Agent 读路径，选择合理。
  - 跨页定位采用有序 `unread_threads` + 复用现有 `before_message_id` 向前翻页（设 20 页上限与超上限兜底），避免引入高风险双游标中段窗口，权衡务实。
  - 跨端分段与跳转目标选择沉淀在 `packages/product-contracts/src/client-parity.ts` 并配套 `src/IM/shared/thread-unread-parity-cases.json`，符合 `refactor-800` 既定机制。
  - 存量私聊话题回填复用 `apps/im-server/src/db.ts` 既有的启动内事务 `schema_migrations` 机制（与现有 13 条增量迁移一致），幂等且无需额外停机 `deployment-prompt.md`。
  - **关键落点遗漏**：真实产品组装入口核查发现漏掉了 iOS SQLite 本地持久化层 `src/IM/ios/NanoIM/Storage/ChatRepository.swift`（见 `R1-C1`）以及 Web 置顶个人助手入口 `src/IM/frontend/src/features/chat/components/personal-agent-entry.tsx`（见 `R1-C2`）。

#### 2. 实际产品组装入口与代码现状核查

- **IM 后端（`apps/im-server/src/`）**：
  - 核查 `threads.ts`（L18-235）、`message-records.ts`（L86-460）、`messaging.ts`（L283-370, L772, L1316-1328, L1460-1604）、`db.ts`（L44-184）、`schema.sql`（L125-197, L582-605）、`notification-projector.ts`（L395-446）、`personal-agent.ts`（L176-178）、`work.ts`（L310-330, L428-454, L543-546）、`server.ts`（L305 `/health` 存在）。
  - 核实 Agent Context 零回归：`work.ts` L432 经 `listAgentFollowedThreads` 查询关注话题（当前无 `c.type='group'` 过滤，`design.md` L98 已明确补齐）；`work.ts` L543-544 仅投影 `{ target, reply_count, latest_at }` 且不调用 `senderView`；`personal-agent.ts` L177 已限定 `chat.type==='group'`；`schema.sql` L596-602 触发器已有 `OR EXISTS (... c.type='direct')`；`threads.ts` L12 `threadAddressesAgent` 已放行 `c.type!='group'`。
  - 发现后端接线缺口与小偏差：见 `R1-W1`（`POST /read` 的 `message_receipts` 过滤、`publishAgent` 的 `message.completed` 缺少 `thread_root_message_id`、`conversation()` 分段推导公式、`direct-thread-unread-v1` 需排除系统提示/外部会话、`db.ts` 当前实际为 13 条而非 8 条迁移、`packages/product-contracts/src/chat.ts` 漏列）。
- **Web / Desktop 前端（`src/IM/frontend/src/`）**：
  - 核查 `chat-workspace-page.tsx`（L813-938, L1058-1186, L1552-1640）、`conversation-sidebar.tsx`（L367-485）、`personal-agent-entry.tsx`（L1-36）、`message-pane.tsx`（L2451-2505）、`thread-column.tsx`（L92-202）、`chat-stream-reducer.ts`、`use-global-message-toast.ts`（L121-162, L284-303, L347-417）、`local-unread-feedback.ts`（L45-53）、`styles/global.css`（L1499-1642, L6099）。
  - 发现真实入口遗漏与断言偏差：PA 私聊被过滤出 `ConversationSidebar` 改由 `PersonalAgentEntry` 独立渲染且 `ConversationSidebar` 现状无任何静音图标/样式（见 `R1-C2`）；Web 乐观未读更新与分段未读冲突（见 `R1-W2`）；Web `MessagePane` 现状并不存在「回到底部」控件（见 `R1-W3`）。
- **iOS 原生端（`src/IM/ios/`）**：
  - 核查 `ChatModels.swift`（L31-79, L188-206）、`ChatListView.swift`（L170-254）、`ThreadView.swift`（L3-27, L58-65, L173-183）、`ConversationView.swift`（L110-221, L392-399, L492-518, L559-574）、`ChatAPI.swift`、`ChatStore.swift`（L830-1253, L1417-1426）、`Storage/ChatRepository.swift`（L125-330, L515-687, L970-1225）、`Tests/ConventionsParityTests.swift`、`NanoIM.xcodeproj/project.pbxproj`（`PBXFileSystemSynchronizedRootGroup`）。
  - 发现严重持久化闭环缺口：`ChatRepository.swift` 每次列表/快照/详情/已读持久化都会通过 SQLite `upsertConversation` + `loadConversations` 回读构造 `Conversation`，当前未存储 `main_unread_count` / `unread_thread_count`（见 `R1-C1`）。

#### 3. 需求覆盖、Delta-Spec 锚点与不误伤检验

- 核对 `spec.md` 5 个场景与 5 组验收标准，以及 `docs/specs/im/{conversations-messages,web-chat-ux,ios-client}.md`：
  - `./scripts/docs-check` 通过（250 篇文档、74 条路由）；`python3 scripts/check_platform_parity.py` 通过。
  - `specs/im/conversations-messages.md`：`MODIFIED` 准确锚定 `### Requirement: 群话题按关注计未读，私聊话题仍算普通新消息`（canonical L770），完整保留群关注者、未关注者、取消后恢复三条已有 Scenario 并扩展取消关注清未读，私聊 Scenario 升级符合 Q2 澄清；`ADDED` 条款不误伤等效实现且明确不改变 Agent `thread_list` 范围。
  - `specs/im/ios-client.md`：`MODIFIED` 准确锚定 `### Requirement: iPhone 能阅读和回复话题`（canonical L327），完整保留 `从消息进入话题`，扩展 `关注与未读和 Web 一致` 并新增同步 Scenario（含置顶个人助手卡片）。
  - `specs/im/web-chat-ux.md`：`ADDED` 新增 `### Requirement: Web IM 区分展示话题未读并提供聊天内快速定位`，不与已有 `Web 能把话题与主时间线引用分开`（canonical L809）冲突；但未像 iOS 那样明确覆盖置顶 PA 入口（并入 `R1-C2`）。

#### 4. 五端对齐矩阵、原型边界、审查编组、Runbook 与 Milestone

- **五端对齐矩阵**：覆盖全部 5 行（Web `shared`、Desktop macOS/Windows `shared`、iOS `native-sync`、Node `platform-exempt`），符合 `scripts/check_platform_parity.py` 规则。
- **原型边界**：`spec.md` 澄清阶段已由用户审阅极简原型并锁定「轻量版」，不强制为流程重做 `prototype.html`；但 `design.md` 对 Web 静音态、窄屏双段排版、`ThreadEntry` 新回复层级、浮层避让与失败/超限兜底状态缺少可审决断（见 `R1-W3`）。
- **审查编组、Runbook 与 Milestone**：G1/G2 编组紧凑合理，但 Runbook 未复用固定 `--profile daily` 模板，且 M1 `[reviewer]` 与 G2 对 iOS 验证深度的口径存在错位（见 `R1-W3`）。

---

### 历史问题闭环

无（本轮为 Round 1）。

---

### Issues

#### `R1-C1`（CRITICAL）：iOS `ChatRepository` SQLite 持久化层遗漏导致分段未读在真实 App 中被静默清空，且 `conversation.read` 实时事件未同步刷新已打开会话的话题状态

- **具体位置**：
  - `docs/changes/feat-849-thread-unread-navigation/design.md`：`现状分析 -> iOS 原生端`（L24-27）、`五端对齐矩阵`（L229）、`Milestones -> M1 范围`（L272）
- **核实证据**：
  1. 在 `src/IM/ios/NanoIM/Storage/ChatRepository.swift` 中，`conversations` 表定义（L230-257）、迁移 `v1`–`v9`（L136-200）、`upsertConversation`（L970-1005）与 `loadConversations`（L1184-1225）均仅持久化 `unread_count`，不含 `main_unread_count` 与 `unread_thread_count`。
  2. 在真实运行路径中，`ChatRepository.applySnapshot`（L524）、`applyConversation`（L530-541）与 `applyConversationList`（L550-563）均将网络响应写入 SQLite 后**立刻通过 `Self.loadConversations(db)` 回读并返回**；`ChatStore.swift` 的 `applyConversationList`（L855-864）和 `persistConversation`（L898-914）直接用该回读结果覆盖 `self.conversations`。
  3. 同时，`ChatStore.swift` 处理 `conversation.read`（L1172-1181）当前仅更新内存中 `conversations[index].unread_count` 并设置 `needsList = true`，未即时更新 `main_unread_count` / `unread_thread_count`，也未在携带 `thread_root_message_id` 时同步更新当前已打开会话的 `timelines[chat]`（根消息 `thread.unread_count`）与 `unreadThreads[chat]`（或标记 `dirtyChats.insert(chat)`）。
- **未修后果**：
  - 仅在 `Features/Chat/` 修改 `ChatModels.swift` / `ChatListView.swift` 而不更新 `Storage/ChatRepository.swift`（新增 `v10` 迁移、读写两列及相应仓储单测），会导致真实 iOS App 每次启动同步、刷新列表或 `markRead` 后将 `main_unread_count` 与 `unread_thread_count` 静默洗回 `nil`，列表行退化为旧的单数字徽标；且仅测无仓储内存态的 `ChatStore` 单测无法暴露该故障。
  - 在 Web 或 iOS 读完/取关话题时，iOS 当前打开的 `ConversationView` 根消息新回复标与跳转胶囊不会即时清零，违背跨端实时同步要求。

---

#### `R1-C2`（CRITICAL）：Web/Desktop 置顶个人助手入口（`PersonalAgentEntry`）与侧栏静音态未纳入方案，导致 PA 私聊与静音会话验收失败

- **具体位置**：
  - `docs/changes/feat-849-thread-unread-navigation/design.md`：`现状分析 -> Web / Desktop 前端`（L19-23）、`Milestones -> M1 范围`（L272）
  - `docs/changes/feat-849-thread-unread-navigation/specs/im/web-chat-ux.md`（L7-10）
- **核实证据**：
  1. 在真实组装入口 `src/IM/frontend/src/features/chat/chat-workspace-page.tsx`（L1592-1608）中，用户的 PA 1:1 私聊被显式过滤出常规会话列表（`sidebarConversations.filter(c => c.id !== personalBinding?.conversation_id)`），转由独立组件 `PersonalAgentEntry`（`src/IM/frontend/src/features/chat/components/personal-agent-entry.tsx`）置顶渲染。
  2. `personal-agent-entry.tsx` L31 独立渲染 `{!pending && (conversation?.unread_count ?? 0) > 0 && <span className="chat-sidebar-row-unread">...</span>}`，未复用侧栏行未读组件，也未读取 `is_muted`。
  3. 同时，核查 `src/IM/frontend/src/features/chat/components/conversation-sidebar.tsx`（L413-482）现状：常规会话行和蒸馏模式行目前**均未渲染任何静音图标或静音低打扰样式**（完全未读取 `c.is_muted`）。
  4. 对比 `design.md` L26（iOS 明确提到「置顶 PA 卡片与普通会话行未读展示」）与 `specs/im/ios-client.md` L17（明确含「置顶个人助手卡片」），Web/Desktop 侧的 `design.md` 与 `specs/im/web-chat-ux.md` 完全遗漏了 `PersonalAgentEntry`，且未在方案中指出 Web 侧栏须补齐静音图标与低打扰徽标样式。
- **未修后果**：
  - Web/Desktop 上与 PA 的 1:1 私聊出现话题未读时（`spec.md` 场景 4 核心场景），侧栏置顶 PA 入口仍只显示混淆的单一红点数字；
  - 静音会话在 Web/Desktop 侧栏缺少静音图标与低打扰话题未读样式，无法满足 `spec.md` 静音场景与 `specs/im/web-chat-ux.md` L10。

---

#### `R1-W1`（WARNING）：后端私聊逐话题已读与事件投影存在多处接线细节缺口

- **具体位置**：
  - `docs/changes/feat-849-thread-unread-navigation/design.md`：`现状分析`（L11-16）、`关键决策 1`（L93-98）、`接口与数据流`（L127-177）、`Milestones -> M1 范围`（L272）
- **核实证据**：
  1. **`POST /im/v1/conversations/:id/read` 的逐人已读回执过滤遗漏**：`apps/im-server/src/messaging.ts` L1470-1480 中，`UPDATE message_receipts SET status=2` 当前使用 `${grouped ? ' AND thread_root_id IS ?' : ''}`。私聊启用逐话题独立已读后，若此处仍仅限 `grouped` 过滤，则阅读私聊主时间线会错误把未打开的私聊话题回复标记为已读回执，反之读话题也会误推进主时间线回执；须对所有非外部会话统一按 `AND thread_root_id IS ?`（主时间线为 `NULL`，话题为 `topic`）隔离。
  2. **`publishAgent` 的 `message.completed` 事件缺少 `thread_root_message_id`**：`apps/im-server/src/messaging.ts` L772 发出的 `message.completed` 仅带 `{ content, token_usage: null }`，且 `apps/im-server/src/message-records.ts` L87-88 仅对 `permission.*` 回查 `this.find(messageId)?.thread_root_id`。结合 `notification-projector.ts` L443 仅对 `group` 在 `notification_hint` 附带 `thread_root_message_id`，当 Agent 通过 `publishAgent` 在**私聊话题**回复时，Web `use-global-message-toast.ts` L347 解析不到 `threadRootId`，会走 L408 `patchConversationPreview` 错误覆盖私聊主时间线的侧栏摘要并漏刷话题未读。建议在 `message-records.ts` `event()` 统一为带 `messageId` 的消息事件补齐 `thread_root_message_id`。
  3. **`conversation()` 分段未读口径与 `direct-thread-unread-v1` 边界未写清**：
     - `conversation_participants` 表无 `main_unread_count` 列，需明确 `conversation()` 由 `thread_follows` 聚合 `unread_thread_count`（`unread_count > 0` 的行数）与 `thread_unread_sum`（`SUM(unread_count)`），并由 `max(0, prefs.unread_count - thread_unread_sum)` 推导 `main_unread_count`（以兼容 `last_read_message_id IS NULL` 的历史入群成员）。
     - `direct-thread-unread-v1` 回填 `thread_deliveries` 时需显式排除 `c.external_source IS NOT NULL` 以及 `m.sender_type='system'` / `thread_unfollowed` 系统行，避免将系统提示误算作未读回复。
  4. **小处现状/范围偏差**：`apps/im-server/src/db.ts`（L47-178）实际已承载 **13** 条 `schema_migrations` 记录（`design.md` L15 误写为 8 条）；后端 `ChatMessage['thread']` 类型定义位于 `packages/product-contracts/src/chat.ts`（L161-167），但 `design.md` 现状与 M1 范围仅列出了 `client-parity.ts`，需补入 `chat.ts` 以保证类型闭环。
- **未修后果**：实施阶段容易出现私聊主时间线阅读误推进话题已读回执、Agent `publishAgent` 私聊话题回复覆盖侧栏主预览、`pnpm typecheck` 契约漏改或历史系统提示被迁移成幽灵未读等问题。

---

#### `R1-W2`（WARNING）：跨端纯函数（`selectUnreadThreadJumpTarget` / `computeConversationUnreadSegments`）与 Web 乐观未读状态契约存在歧义

- **具体位置**：
  - `docs/changes/feat-849-thread-unread-navigation/design.md`：`关键决策 5`（L118-121）、`跳转胶囊可见性与多话题巡检规则`（L211-220）
- **核实证据**：
  1. **跳转胶囊展示数字 `N` 的口径未定义且与 `spec.md` 存在潜在歧义**：`spec.md` L133 写「标明当前会话未读话题数」，而 `design.md` L217-218 写「若 `below` 非空展示 `↓ N 条未读话题`；否则若 `above` 非空展示 `↑ N 条未读话题`」，未明确 `N` 究竟是该方向屏外数（`below.length` / `above.length`）、总屏外数（`above.length + below.length`）还是会话总未读话题数（`unread_threads.length`）。当 3 条未读话题中 1 条可见、1 条在上方、1 条在下方时，三种口径分别产出 `1`、`2`、`3`。由于该函数是双端共享黄金向量（`thread-unread-parity-cases.json`）的契约核心，必须明确唯一口径。
  2. **未加载根消息分类条件自相矛盾**：`design.md` L214 写 `未加载且 root_created_at > loadedNewestCreatedAt 且存在更新页`，但决策 4 明确不引入中段窗口，时间线始终直达最新尾页，不存在「更新页」；同时未定义未加载根消息 `root_created_at` 落在已加载区间内（如时间偏移或短暂竞态）时的归类兜底（归 `above` 还是等待对齐）。
  3. **Web 乐观未读更新与分段未读冲突**：
     - `src/IM/frontend/src/features/notifications/local-unread-feedback.ts` L49-50 在 `unread_count === 0` 时仅将 `unread_count` 补为 `1`，未同步 `main_unread_count` / `unread_thread_count`；
     - `src/IM/frontend/src/features/chat/hooks/use-global-message-toast.ts` L133-155（`patchConversationPreview`）在用户位于 `/chat` 之外页面收到新主消息时仅更新 `unread_count`，保留旧的 `main_unread_count: 0`，且不会触发 `chat-workspace-page.tsx` 的 250ms 列表刷新。
     - `design.md` 未定义 `computeConversationUnreadSegments` 在「显式存在 `main_unread_count: 0, unread_thread_count: 0` 但 `unread_count > 0`（或 `local_unseen: true`）」时的权威降级/对齐规则，也未说明 `use-global-message-toast.ts` 如何同步维护 `main_unread_count`。
- **未修后果**：Web TS 与 iOS Swift 实现的黄金向量语义可能不一致；用户在非聊天页收到新消息切回列表或收到实时消息的瞬间，可能出现未读标消失（`0 + 0`）或主/话题段闪烁跳变。

---

#### `R1-W3`（WARNING）：前端体验关键视觉与状态决策欠明确，且 Runbook 与 M1/G2 验收边界不对齐

- **具体位置**：
  - `docs/changes/feat-849-thread-unread-navigation/design.md`：`跳转胶囊可见性与多话题巡检规则`（L217-220）、`本次审查安排`（L232-239）、`Runbook for Reviewer`（L258-266）、`Milestones`（L268-272）
- **核实证据**：
  1. **Web 现状断言错误与浮层避让缺口**：`design.md` L217 写「在消息区底部（紧邻“回到底部”控件）展示 `↓ N 条未读话题`」，但核实 `src/IM/frontend/src/features/chat/components/message-pane.tsx`：**Web 端目前根本没有「回到底部」控件**（仅 iOS `ConversationView.swift` L140-142 在 `.bottomTrailing` 有 `LatestMessagesButton`）。此外，Web 顶部已有 `.im-work-chat-navigation` 定位条（`chat-workspace-page.tsx` L1552），iOS 顶部已有 `location != nil` 进度胶囊（`ConversationView.swift` L134-139）与 `copied` 轻提示（L216），方案未说明新跳转胶囊与这些既有浮层的相对定位与避让。
  2. **核心 UI 状态与文案决策未收口**：方案未说明（a）Web 静音图标与低打扰分段徽标在 390px 窄屏长标题/长预览下的挤压与截断规则（如 `99+ · 话题 12`）；（b）`ThreadEntry`（含 2 行 `recent_replies` 预览）与 iOS `TopicEntryButton` 中新回复未读徽标的视觉层级及中英文文案格式（例如 `4 条回复 · 2 条新回复` / `4 replies · 2 new`）；（c）跳转胶囊在「补拉加载中 / 补拉网络失败可重试 / 超过 20 页上限直达该话题兜底按钮」三种状态下的呈现方式与关闭交互。
  3. **Runbook 未对齐固定 `--profile daily` 模板且未写清增量数据准备**：按 `docs/development/frontend-experience.md` L25 与 `docs/development/worktree-runtime.md` L69-90，常规真实产品验收应使用 `./scripts/e2e-up.sh --profile daily --wt <目录>`（`daily` 模板自带真实 PA、主人私聊与私密群，恰好覆盖场景 1–4；而 `design.md` L262 所写的无参 `./scripts/e2e-up.sh` 默认 profile 并无 PA），且需写清 G2 需额外构造的增量测试数据（跨页主消息 + 屏幕外未读话题 + 静音会话）。
  4. **M1 `[reviewer]` 退出标准与 G2 审查范围口径错位**：M1 `[reviewer]`（L272）要求验收「Web 桌面/移动端与 iOS 会话列表分段展示准确」与「Web/iOS 多端实时同步」，但 `本次审查安排` G2（L239）明确声明 iOS 仅在 G1 核对 SwiftUI 代码与 Swift 单元测试（「如实记录无真机模拟器画面边界」）。按 `docs/development/frontend-experience.md` L17，未实测的平台界面不得写成体验 pass，M1 `[reviewer]` 与 G2 须明确区分「Web 实测界面 + iOS 编译/契约/状态单测，模拟器视觉留为显式边界」或明确将 iOS 模拟器纳入 G2。
- **未修后果**：Web/iOS 界面实现缺少统一视觉层级与异常态约定，窄屏与多浮层场景易出现遮挡或风格分裂；G2 验收起栈缺少 PA 环境，且面对 M1 `[reviewer]` 与 G2 口径冲突时难以判定通过条件。

---

### Recommendations

- **`R1-R1`**：`src/IM/ios/NanoIM.xcodeproj/project.pbxproj` 已对 `Tests` 目录使用 `PBXFileSystemSynchronizedRootGroup`，且已有 3 份共享测试向量均采用符号链接方式接入（如 `src/IM/ios/Tests/unread-badge-test-cases.json -> ../../shared/unread-badge-test-cases.json`）。建议在 `design.md` 中顺手注明为 `thread-unread-parity-cases.json` 建同名符号链接，避免实施者误改 `project.pbxproj`。
- **`R1-R2`**：建议在 `apps/im-server/src/messaging.ts` L1316-1328 的 `conversation.preference_updated` 广播载荷中也一并携带 `main_unread_count` 与 `unread_thread_count`，与 `conversation.read` 保持完全对称。

---

### Author Resolutions

- **`R1-C1`** (`accepted`): 核实 `src/IM/ios/NanoIM/Storage/ChatRepository.swift` 确会在 `applySnapshot`/`applyConversation`/`applyConversationList` 后通过 `loadConversations` 回读覆盖内存，且 `ChatStore.consume` 处理 `conversation.read` 未更新分段未读与已打开会话话题状态。已在 `design.md`（现状分析、架构总览、关键决策 5、五端对齐矩阵、风险与回退、一次性部署迁移与 M1 范围/退出标准）补入 `ChatRepository` GRDB `v10` 迁移（新增 `main_unread_count` 与 `unread_thread_count` 持久化读写及往返单测）以及 `ChatStore.consume` 即时更新已打开会话 `timelines[chat]` / `unreadThreads[chat]`。
- **`R1-C2`** (`accepted`): 核实 `chat-workspace-page.tsx` L1592-1608 将 PA 私聊独立交由 `components/personal-agent-entry.tsx` 渲染，且 `conversation-sidebar.tsx` 现状未渲染 `is_muted` 静音图标/样式。已在 `design.md`（现状分析、架构总览、关键决策 2、视觉与状态决断、五端对齐矩阵、G2 审查安排与 M1 范围/退出标准）及 `specs/im/web-chat-ux.md` 纳入共享 `ConversationUnreadBadge` 组件覆盖 `ConversationSidebar` 与 `PersonalAgentEntry` 并补齐静音图标与低打扰样式。
- **`R1-W1`** (`accepted`): 核实全部 4 处后端接线细节均成立。已在 `design.md`（现状分析、关键决策 1/2、接口与数据流及 M1 范围/退出标准）明确：① `POST /read` 的 `message_receipts` 更新对所有非外部会话统一按 `thread_root_id IS ?` 隔离；② `MessageRecords.event()` 对所有带 `messageId` 的消息事件补查 `thread_root_message_id`（覆盖 `publishAgent` 的 `message.completed`）；③ `conversation()` 分段未读由 `max(0, prefs.unread_count - sum(thread_follows.unread_count))` 推导，`direct-thread-unread-v1` 显式排除外部会话、`sender_type='system'` 与 `thread_unfollowed` 行；④ 修正 `db.ts` 迁移数为 13 条并补入 `packages/product-contracts/src/chat.ts`。
- **`R1-W2`** (`accepted`): 核实跨端纯函数口径与 Web 乐观未读冲突。已在 `design.md`（关键决策 5 与「跨端纯函数精确契约」）唯一确定：① 胶囊数字 `N` 恒为当前会话总未读话题数 `unreadThreads.length`；② 主时间线无「更新页」，未加载根消息统一归入 `above`；③ 明确 `computeConversationUnreadSegments` 撕裂保护兜底（`threads === 0 && main === 0 && total > 0` 回退 `{ main: total, threads: 0 }`）与 `use-global-message-toast.ts` / `local-unread-feedback.ts` 同步更新 `main_unread_count` 及话题事件不覆写主预览。
- **`R1-W3`** (`accepted`): 核实 Web 现状无「回到底部」控件且需对齐前端视觉决断、Runbook 与验证边界。已在 `design.md` 修正 Web 现状断言，补充 Web/iOS 浮层避让、390px 窄屏截断与静音样式、`ThreadEntry`/`TopicEntryButton` 文案层级、加载/重试/超 20 页直达打开兜底状态，将 Runbook 改为 `./scripts/e2e-up.sh --profile daily --wt ...` 并写清增量造数步骤，同时对齐 M1 `[reviewer]` 与 G1/G2 对 iOS 验证边界的口径。
- **`R1-R1`** (`accepted`): 已在 `design.md` 注明使用 `src/IM/ios/Tests/thread-unread-parity-cases.json -> ../../shared/thread-unread-parity-cases.json` 符号链接接入 `PBXFileSystemSynchronizedRootGroup`，不改动 `project.pbxproj`。
- **`R1-R2`** (`accepted`): 已在 `design.md`（关键决策 2 与接口与数据流）明确 `conversation.preference_updated` 同步携带 `main_unread_count` 与 `unread_thread_count`。


---

## Round 2

### Metadata

- **reviewer_target**: Independent Gate 2 Design Reviewer (`change-design-reviewer`, Antigravity subagent `89b07cda-2787-4fbf-909d-040b596b7ceb`)
- **review_mode**: `delta`
- **mode_reason**: 本轮仅修订 `design.md` 与 `specs/im/web-chat-ux.md` 以关闭 Round 1 的 2 CRITICAL / 3 WARNING 及 2 条建议，`spec.md`、`specs/im/conversations-messages.md` 与 `specs/im/ios-client.md` 未变化；按有界设计变化执行 `delta` 复审，逐项核实历史问题闭环并检查新增/修订段落是否引入新矛盾或回归。
- **started_at**: `2026-12-01T18:22:20+09:00`
- **completed_at**: `2026-12-01T18:23:05+09:00`
- **duration**: `45s`

### Verdict

**Approved** (`0 CRITICAL / 0 WARNING`)

---

### Coverage 与证据

- **未受影响部分（`retained_from: Round 1`）**：
  - `spec.md` 需求范围与用户场景、`specs/im/conversations-messages.md` 与 `specs/im/ios-client.md` 锚点及场景保留、架构包边界（`AGENTS.md` / `SPEC.md`）、`listAgentFollowedThreads` 与 Agent Context 零影响边界（`work.ts`、`personal-agent.ts`、`schema.sql` 触发器、`threads.ts`）、`direct-thread-unread-v1` 采用 `db.ts` 启动内幂等迁移无需 `deployment-prompt.md` —— 以上均未在本轮变更，沿用 Round 1 代码核实证据。
- **本轮变更与波及范围核查**：
  - 全量复读修订后的 `design.md`（L1-319）与 `specs/im/web-chat-ux.md`（L1-22）。
  - 验证新增的 `computeConversationUnreadSegments` 撕裂保护规则（`threads === 0 && main === 0 && total > 0` 回退 `{ main: total, threads: 0 }`）与 `use-global-message-toast.ts` 同步更新 `main_unread_count` / 话题事件不覆写主预览的组合，在常规已读、单段/双段并存、非 `/chat` 页新主消息与话题消息到达时均无逻辑矛盾。
  - 验证 `selectUnreadThreadJumpTarget` 的唯一数字口径（`totalUnreadThreads = unreadThreads.length`）、未加载根消息统一归入 `above`（与单连续尾页时间线决策 4 一致）及 `below[0]` / `above[0]` 巡检规则自洽，可直接映射为跨端黄金向量 `thread-unread-parity-cases.json`。
  - 验证 `specs/im/web-chat-ux.md` 新增对置顶 PA 入口、窄屏不溢出折行、静音低打扰与超上限兜底的约束未与 `docs/specs/im/web-chat-ux.md` 已有条款冲突。
  - 复跑 `./scripts/docs-check`（251 篇文档、74 条路由通过）与 `python3 scripts/check_platform_parity.py`（通过）。

---

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` | `design.md` 现状分析（L26-27）、架构总览（L83）、关键决策 5（L135）、五端对齐矩阵（L270）、风险与回退（L291）、一次性部署迁移（L298）与 M1 范围/退出标准（L319）已完整纳入 `Storage/ChatRepository.swift` GRDB `v10` 迁移（新增 `main_unread_count` / `unread_thread_count` 列及 `upsertConversation`/`loadConversations` 读写和往返单测）以及 `ChatStore.consume` 实时更新新字段与已打开会话 `timelines[chat]` / `unreadThreads[chat]`。 | `closed` |
| `R1-C2` | `accepted` | `design.md` 现状分析（L22）、架构总览（L77）、关键决策 2（L115）、视觉决断（L216-219）、五端对齐矩阵（L267）、G2（L280）与 M1（L319）已引入共享 `ConversationUnreadBadge` 覆盖 `ConversationSidebar` 与置顶 `PersonalAgentEntry` 并补齐静音图标与低打扰样式；`specs/im/web-chat-ux.md`（L5, L7-10）已同步覆盖置顶 PA 入口与静音低打扰要求。 | `closed` |
| `R1-W1` | `accepted` | `design.md` 已逐条闭合：① `POST /read` 的 `message_receipts` 对所有非外部会话统一按 `AND thread_root_id IS ?` 隔离（L14, L102, L258, L319）；② `MessageRecords.event()` 对带 `messageId` 事件统一补查 `thread_root_id` 覆盖 `publishAgent` 的 `message.completed`（L13, L62, L104, L241, L319）；③ `conversation()` 明确 `max(0, prefs.unread_count - sum(thread_follows.unread_count))` 推导且 `direct-thread-unread-v1` 排除外部会话与系统/`thread_unfollowed` 行（L105, L113, L290, L319）；④ `db.ts` 迁移数已修正为 13 条（L15），`packages/product-contracts/src/chat.ts` 已补入范围与契约（L17, L71, L149, L319）；⑤ `R1-R2` 已同步并入 `conversation.preference_updated`（L14, L114, L185）。 | `closed` |
| `R1-W2` | `accepted` | `design.md`「跨端纯函数精确契约」（L190-213）已唯一收口：① 胶囊数字 `N` 恒为 `totalUnreadThreads = unreadThreads.length`（与 `spec.md` 一致）；② 删除不存在的「更新页」假设，未加载根消息统一归入 `above`；③ 明确 `computeConversationUnreadSegments` 撕裂保护兜底及 `use-global-message-toast.ts` / `local-unread-feedback.ts` 乐观同步策略；④ `R1-R1` 已注明在 `src/IM/ios/Tests/` 建符号链接接入共享向量（L30, L44, L133, L319）。 | `closed` |
| `R1-W3` | `accepted` | `design.md` 已修正 Web 无「回到底部」控件的现状断言（L23, L223），补齐 Web/iOS 浮层避让（L223-224）、390px 窄屏截断与静音样式（L217-219）、`ThreadEntry`/`TopicEntryButton` 文案层级（L220-221）与加载/重试/超 20 页打开兜底态（L225-229）；Runbook 已改用 `--profile daily --wt ...` 并写清增量造数步骤（L304-311）；M1 `[reviewer]` 与 G1/G2 已一致明确 Web 浏览器实测 + iOS 代码/持久层/单测及无模拟器画面边界（L270, L279-280, L319）。 | `closed` |

---

### Issues

无（`0 CRITICAL / 0 WARNING`）。

---

### Recommendations

无。
