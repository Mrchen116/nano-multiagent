# Design Review — feat-887-conversation-tasks-panel

## Round 1

### Metadata

- **reviewer**: `change-design-reviewer` (Gate 2 independent subagent)
- **target**: `docs/changes/feat-887-conversation-tasks-panel/` (`spec.md`, `design.md`, `specs/im/task-graphs.md`, `specs/im/ios-client.md`, `milestones/M1/`, `milestones/M2/`)
- **review_mode**: `full`
- **mode_reason**: Round 1 首轮全量独立设计审查，覆盖现状断言、产品组装入口、架构边界与复用、关键决策、接口数据流、前端体验与原型边界、Agent Context / 随包内置 Skill 影响、delta-spec、五端对齐矩阵、审查安排、Runbook 与 Milestones。
- **started_at**: `2026-12-07T18:54:25+09:00`
- **completed_at**: `2026-12-07T19:02:33+09:00`
- **duration**: `8m 8s`

### Verdict

**Issues Found** (`1 CRITICAL` / `4 WARNING` / `2 Recommendations`)

整体架构方向成立（向后兼容扩充 `task-activity` 单路径聚合、桌面端单右栏互斥、全端复用既有详情抽屉与编辑器、M1/M2 按工具链垂直拆分），但核对产品组装入口代码后，发现 **1 处会直接破坏核心验收契约的接口/数据流错误（`R1-C1`）**，以及 **4 处会导致 M1/M2 下游实质走偏或双端行为分叉的设计缺口（`R1-W1` ~ `R1-W4`）**，需修订 `design.md`（及必要时微调 delta-spec 边界说明）后复审。

---

### Coverage 与证据

1. **现状断言与产品组装入口核对**
   - **共享契约与生成链路**：核对 `packages/product-contracts/src/im-task-http.ts:36,63` 与 `scripts/generate-client-contracts.ts:288-300`，确认 `taskHttp.activity` 路径为 `GET /im/v1/conversations/:conversation_id/task-activity`，当前仅返回 7 字段，且 `generate-client-contracts.ts` 自动生成 `GeneratedContracts.swift` 与 `NativeHTTPValidation.js`（已核对 `GeneratedContracts.swift:275,558`）。
   - **IM 后端**：核对 `apps/im-server/src/task-graphs.ts:478-504,776-798,844-965,1068-1074,1334-1364,1451-1527`、`apps/im-server/src/conversation-access.ts:108-157`、`apps/im-server/src/messaging.ts:900-906`。
     - 现状断言中关于 `activity` 仅查 `task_node_chat_activity`、`summary(d, n)` 会从 `root` 泄漏 `proposed_for_user_id`/`wait`、`task_graph` 实时事件通过 `persistTaskNotice` 触发 `system_notice.kind === "task_graph"` 均为实证属实。
     - **但发现 2 处与代码事实不符或冲突**：① `apply` 省略 `conversation_id` 时会将 `n.last_chat_id` 置空且不更新 `task_node_chat_activity`（见 `R1-C1`）；② `focus` 的 `sectionFor` 会排除有子节点的父节点且 `in_review` 不含 `isMe(n.assignee)`，与直接复用 `isNodeForMe` 存在冲突（见 `R1-W1`）。
   - **Web / Desktop 共享前端**：核对 `src/IM/frontend/src/features/chat/chat-workspace-page.tsx:739-740,1954-1963,2082,2210`、`message-pane.tsx:358-363,468-481,1332-1356,1708-1725`、`group-task-panel.tsx`、`task-detail-drawer.tsx:231-252,554-661`、`task-editor.tsx:46-73,165-171,209-228`、`task-graphs-api.ts:59-72,233-252`、`task-graphs-page.tsx:384-405`、`task-graphs.css:160-161,331-332,360-367,399`。
     - 确认当前仅 `isGroupKind` 渲染 `GroupTaskPanel`，且 `task-panorama.test.tsx:252` 与 `stale-while-error.test.tsx:15` 引用了 `GroupTaskPanel`。
     - **发现关键断口**：`draftSeed` 在 `MessagePane:471` 是覆盖语义而非追加；`TaskDetailDrawer:645` 强依赖 `node.last_chat_id`；`TaskDetailDrawer:231-251,624-632` 的目标全景图入口分拆在 `onOpenGoal` 与 `onEnter` 两处；Web 未排除 `is_observer` / `external_source`（见 `R1-C1`、`R1-W2`、`R1-W3`）。
   - **原生 iOS**：核对 `src/IM/ios/NanoIM/Features/Chat/ConversationView.swift:286-398,866`、`ChatInfoView.swift:69-95`、`ChatStore.swift:758-805,1368-1372`、`TaskModels.swift:351-360`、`TaskGraphView.swift:3-27,558-606,722-752,797-873,978-1035`、`TaskEditorView.swift:164-176,242-255`、`TaskEmbeddedCardsView.swift:49-74`、`NanoIMApp.swift:425-470`。
     - 确认 `ChatStore.prepareTaskReference` + `resolvePendingThreadRoot` 已实现线程失效回退主草稿与同会话原位落地；但 `TaskNodeView` 在被 push 进 `ConversationTasksView` 导航栈时存在重复「关闭」按钮、未定义 `onOpenGraph` 路径以及 `ChatInfoView` 嵌套 `NavigationStack` 风险（见 `R1-W3`）。

2. **架构边界、职责与复用判断**
   - 依赖方向完全合规：仅修改 `packages/product-contracts`、`apps/im-server`、`src/IM/frontend`、`src/IM/ios`，不触及 `apps/node`、`packages/dsh-integration` 或 PA/Channels。
   - **复用评估**：升级单一 `task-activity` 端点（不新增冗余路由）、复用 `user-stream-runtime` / `.nanoTaskGraphChanged` 实时失效机制、原地替换 `GroupTaskPanel` / `GroupTasksView`（避免双轨列表）、复用 `TaskDetailDrawer` / `TaskEditor` / `TaskDetailLoader` / `TaskEditorView` 均是低维护成本的合理方案；但复用现有写组件时必须补齐「会话上下文 `conversation_id` 传递」与「嵌入态导航/按钮适配」，不能仅假设零改造直接复用。

3. **用户约束与非目标核对**
   - 对照 `spec.md` Q1–Q4 与非目标：全普通会话统一无角标入口、方案 A 原地详情与新建 + 按需进全景图、桌面跨会话跟随 + 单右栏互斥、行动优先九态分组 + 「全部 / 与我有关」活跃数、三端（Web/Desktop + 原生 iOS）同步均已映射到设计中；无新增 Raft 式多列拖拽或消息即任务模型。
   - 一次性部署迁移：已核实无 SQLite 表结构变更或历史数据迁移，标注「无」属实。

4. **前端体验与原型边界判断（`frontend-experience-review` 设计模式）**
   - **原型边界**：本变更核心在既有 `MessagePane` 右侧伴随槽位承载行动优先分组列表，详情与新建直接复用现有设计系统组件，且用户已在 Q1–Q4 明确确认信息组织与单右栏互斥规则，**无需另建 `prototype.html` 或 SwiftUI 独立原型**（符合 `prototype-and-runbook.md` 原型判断边界，不因此阻断）。
   - **体验与交互闭合检查**：
     - 顶栏克制无角标、组头承担状态展示以消除行内重复徽章、活跃 5 态展开 + 其余 4 态折叠符合「Let the UI speak for itself」与对话优先原则。
     - 但就地编辑后「去聊天讨论」消失或引用覆盖草稿（`R1-C1`）、打开话题与桌面开关偏好耦合导致再次点击任务图标可能误关闭（`R1-W2`）、Web 抽屉在已身处当前聊天时若传 `returnChatId` 会出现冗余「← 返回聊天」且根节点全景图入口与子节点分叉、iOS push `TaskNodeView` 出现「< 返回」与「关闭」双退回按钮（`R1-W3`）均为真实体验与交互缺陷。

5. **Agent Context 与随包内置 Skill 影响核对**
   - 已独立检索 `packages/personal-assistant/assets/skills/`（`grep "本群任务|task-activity|GroupTaskPanel|群任务"` 返回空），且未改动 Agent 工具 schema、提示词、上下文注入或 `task_context_index`，确认无 Agent Context 与随包内置 Skill 影响。

6. **Delta-spec 核对**
   - `specs/im/task-graphs.md` 正确锚定 `docs/specs/im/task-graphs.md` 的 `### Requirement: 群任务视图记录本群创建及编辑的节点`，保留了「跨群分解与协作」「独立生命周期与最后更新聊天」「保留原图浏览与讨论入口」「从关联 Thread 的任务回聊或引用回聊直接定位原 Thread」四个原有 Scenario 并扩展新场景；未发现会误判等价合规实现的过度实现绑定条款。
   - `specs/im/ios-client.md` 以 `## ADDED Requirements` 正确锚定 `docs/specs/im/ios-client.md`，与现有「群详情看到群名、成员与群任务」条款兼容。
   - 运行 `python3 scripts/docs_check.py` 确认本 unit 内所有文档链接、格式与五端对齐矩阵均无报错（脚本仅报仓库既有无关研究文档的 5 条历史断链）。
   - 小瑕疵：delta-spec 中的「所有普通会话」需在 `design.md` 中明确 Web 与 iOS 对 `is_observer` 与 `external_source` 的统一排除/呈现边界（并入 `R1-W2`）。

7. **五端对齐矩阵、审查安排、Runbook 与 Milestones 核对**
   - 五端对齐矩阵完整覆盖 `Web` (`native-sync`)、`Desktop (macOS)` (`shared`)、`Desktop (Windows)` (`shared`)、`iOS` (`native-sync`)、`Node (macOS / Windows / Linux)` (`platform-exempt`)，理由准确。
   - 审查安排覆盖代码/契约回归（`change-code-review`）、Web/Desktop 真实体验与旅程（`frontend-experience-review` + `product-journey-review`）、iOS 布局与导航真实客户端验证（符合 `docs/development/frontend-experience.md` 中“涉及 iOS 布局与导航须在真实客户端实测”的要求）。
   - M1 与 M2 为串行依赖（G1 -> G2），文件范围无冲突，均为完整可独立验收的端到端垂直交付。
   - **Runbook 验收前置缺口**：未使用 `frontend-experience.md` 规定的日常验收模板 `./scripts/e2e-up.sh --profile daily`，也未列出必验旅程所需补充账号/会话夹具的准备方式（见 `R1-W4`）。

---

### 历史问题闭环

无（Round 1 首轮审查）。

---

### Issues

#### `R1-C1` [CRITICAL] 会话内就地写入未闭合 `conversation_id` 上下文，且 Web 引用回聊设计误用覆盖式 `draftSeed` 并遗漏 `TaskDetailDrawer` 对 `node.last_chat_id` 的硬依赖

- **位置**：`design.md`「可复用能力」L39–L40、「关键决策 4」L108–L112、`M1` / `M2` 范围。
- **证据**：
  1. `apps/im-server/src/task-graphs.ts:844-845,960,1068-1074`：执行 `apply` 时 `const chat = args.conversation_id ?? null`，随后 `for (const n of doc.nodes) if (changed.includes(n.id)) n.last_chat_id = chat`，且仅在 `if (chat)` 时写入/刷新 `task_node_chat_activity`。
  2. 现有客户端写入口均未传 `conversation_id`：Web `applyTaskOperations`（`src/IM/frontend/src/features/tasks/task-graphs-api.ts:245-252`）、Web `TaskEditor`（`task-editor.tsx:165-170`）、iOS `TaskNodeView`（`TaskGraphView.swift:906,914,922,936`）及 iOS `TaskEditorView`（`TaskEditorView.swift:247`）。
  3. `src/IM/frontend/src/features/tasks/task-detail-drawer.tsx:645-660` 仅当 `node.last_chat_id` 非空时才渲染 `onDiscuss`（「去聊天讨论」）按钮；当 `node.last_chat_id` 为 `null` 时会退化为普通 `<Link to={taskChatPath(...)}>{t("tasks.goChat")}</Link>`，彻底跳过 `onDiscuss` 与草稿追加。
  4. `design.md:111` 声明跨群目标「沿用既有跳转 `taskChatPath(...)` 带 `draftSeed`」，但核查 `src/IM/frontend/src/features/chat/components/message-pane.tsx:468-471` 可知 `draftSeed` 执行的是**整段覆盖**（`editDraft({ draft: draftSeed.text, draftMentions: [], ... })`）；而现有任务页真正的追加机制位于 `src/IM/frontend/src/features/tasks/task-graphs-page.tsx:384-405`，是通过 `composerStoreFor(userId)` + `editComposerDraft(store, draftKey, { draft: `${current.draft}...` }, targetChatId)` 直接追加草稿再路由跳转（且 `MessagePane` 与 `ThreadColumn` 均实时订阅同一个 `composerStore`）。
- **未修后果**：
  - 用户在会话任务面板原地点击批准、改状态、领取或编辑保存后，服务端会把 `node.last_chat_id` 清空为 `null`（违背 `docs/specs/im/task-graphs.md`「快捷回聊指向实际最后更新的有权访问聊天」），同时跨群编辑不会刷新当前会话的 `task_node_chat_activity`；紧接着 Web 详情抽屉的「去聊天讨论」按钮直接消失。
  - 若实施按 `design.md:111` 传入 `draftSeed` 实现引用回聊，会直接**覆盖用户尚未发送的聊天草稿**，违反 `spec.md`「不覆盖已有未发草稿」验收标准。
- **修订方向**：
  - 明确 Web 与 iOS 在会话内就地执行 `apply`（含详情快捷拍板/改态/领取与 `TaskEditor` 保存）时：仅当**当前所在会话可写**（`currentConversation.can_write === true`，避免触发 `task-graphs.ts:845` 的 `this.writable(chat, user)` 拒写）时透传 `conversation_id: currentConversationId`（或当跨群编辑时按同一规则记录本会话活动）。
  - 明确 Web `TaskDetailDrawer` 在会话内就地打开时，即使 `node.last_chat_id` 历史为 `null`（例如曾在全局 `/tasks` 编辑过），也允许以 `node.last_chat_id ?? graph.conversation?.id` 触发 `onDiscuss`（或对当前可写会话提供「引用到当前聊天草稿」），不退化为丢失引用的普通 `<Link>`。
  - 修正 `design.md:111` 的 Web 草稿追加实现方案：同会话与跨群引用回聊统一复用 `composerStoreFor(userId)` + `editComposerDraft`（按 `threadRoot ? threadDraftKey(targetChatId, threadRoot) : targetChatId` 追加，绝不使用覆盖式 `draftSeed`）；同会话若命中有效 `thread_root_id` 则原地调用 `openThread(threadRoot)`，否则关闭详情抽屉并聚焦主输入框，跨群则追加草稿后 `navigate(taskChatPath(targetChatId, threadRoot))`。

#### `R1-W1` [WARNING] `isNodeForMe` 与 `focus` 共享口径存在父节点（`hasChildren`）、`in_review` 负责人及跨群归属冲突，且并集 `updated_at` 优先级未定

- **位置**：`design.md`「可复用能力」L37、「关键决策 1」L91–L94、「关键决策 2」L97、「接口与数据流」L130。
- **证据**：
  1. `apps/im-server/src/task-graphs.ts:1490-1521` 中 `focus` 的 `sectionFor(n)` 针对 `doing`/`waiting`/`todo` 显式排除了有子节点的父节点（`if (!hasChildren) return "active"`，L1518–L1519），而多节点根节点改由单独的 `goalInScope`（L1459–L1467，包含「任一子节点分配给本人」）决定；而 `design.md` 决策 2 明确要求会话面板**保留全部父子节点、不隐藏父节点**。
  2. `sectionFor(n)` 的 `in_review` 分支（L1508–L1509）仅判断 `isOwnPrivateOrAgentDirect || createdByMe || parentIsMine || isMe(root.assignee)`，未包含 `isMe(n.assignee)`；若某团队群任务由他人创建并分配给本人且处于 `in_review`，直接复用 `sectionFor` 会使其在「与我有关」中消失。
  3. 对跨群活动节点（`doc.conversation_id !== conversation_id`），`isOwnPrivateOrAgentDirect` 必须基于任务**固定归属会话** `doc.conversation_id`（及其 `space_id`）计算，不能基于当前查询的 `conversation_id`（否则在 PA 私聊编辑过的团队公开群他人任务会被误判为 `is_for_me: true`）。
  4. 并集去重（归属本会话节点 ∪ `task_node_chat_activity`）未明确 `updated_at` 取值：若某本地任务 T1 在本群创建，T2 在全局 `/tasks` 或他群更新，采用 `a.updated_at`（T1）而非 `n.updated_at`（T2）会导致排序与时间戳回退。
- **未修后果**：M1 实现若机械抽取 `sectionFor` 作为 `isNodeForMe`，会导致多节点长线目标根节点在「与我有关」下离奇消失（连带顶部活跃计数失准），或跨群任务错判 `is_for_me`、本地任务按过时活动时间排序。
- **修订方向**：在 `design.md` 中明确写出 `isNodeForMe` 的完整共享语义表（明确：① 基于 `doc.conversation_id` 判定 `isOwnPrivateOrAgentDirect`；② 在 `activity` 中不应用 `focus` 的 `!hasChildren` 隐藏规则，并界定多节点根节点在「与我有关」下的归属条件是否对齐 `goalInScope` 还是仅节点自身；③ `in_review` 与 `done`/`closed`、`proposed`、`waiting` 的逐态归属；④ 并集去重时 `updated_at` 统一取 `n.updated_at` 或 `max(n.updated_at, a.updated_at)`）。

#### `R1-W2` [WARNING] `is_observer` / `external_source` 非普通会话边界在 Web 与 iOS 间未对齐，且桌面端右栏状态机未区分「持久化偏好 `open`」与「话题临时覆盖」

- **位置**：`design.md`「关键决策 3」L101–L106、「关键决策 4」L112、「五端对齐矩阵」L196,L199、`specs/im/task-graphs.md` L9。
- **证据**：
  1. `design.md:112` 为 iOS 明确限定了「仅非 observer 普通会话显示」，但对 Web（`chat-workspace-page.tsx:2082,2210`）完全未说明如何处理 `activeConversation.is_observer` 与 `activeConversation.external_source`。实际上 `apps/im-server/src/conversation-access.ts:128-129` 会对 `is_observer` 返回合法只读会话，而现有代码 `chat-workspace-page.tsx:1944,2184,2395`、`message-pane.tsx:1332,1708`、`ConversationView.swift:286,866` 均对 `is_observer` 与 `external_source` 做显式分支隔离。
  2. `chat-workspace-page.tsx:1954-1963` 中话题栏由 URL `?thread=`（`threadLocator`）驱动，`MessagePane` 内部渲染 `ThreadColumn`，而任务面板作为 `ChatWorkspacePage` 兄弟节点渲染。`design.md:103-105` 仅写「打开任意话题时关闭当前任务栏展示」「在话题打开状态下点击顶栏任务按钮时调用 `closeThread()` 并打开任务栏」，未界定：
     - 打开话题（含 `?thread=` 深链）或切入 `is_observer`/空会话时，是否**保留** `localStorage` 中的 `desktopOpen = true`（仅临时隐藏右栏）还是覆写为 `false`；
     - 若保留 `desktopOpen = true`，在话题打开状态下点击顶栏任务按钮时，逻辑必须判断当前实际可见态 `tasksVisible = desktopOpen && !threadLocator`（为 `false` 时 `closeThread()` + `setDesktopOpen(true)`），否则误按 `!desktopOpen` 翻转会把任务栏关掉；
     - 在话题栏点 `×` 关闭话题后，桌面端应恢复已开启的任务栏还是保持关闭，也需明确收口。
- **未修后果**：Web 与 iOS 对观察会话/外部影子会话入口不一致；桌面端用户看一眼话题就丢掉跨会话常开偏好，或从话题点顶栏任务按钮一次点不开/反切关闭。
- **修订方向**：① 明确 Web 与 iOS 使用同一条「普通会话判定」谓词（例如 `!conversation.is_observer && !conversation.external_source`，或若外部影子会话允许只读浏览则三端显式一致声明）；② 明确桌面端右栏状态机区分持久化偏好 `desktopOpen` 与有效显示态 `isTasksRailVisible`（打开话题、访问欢迎页/非普通会话/失权时不破坏跨会话偏好，或明确关闭话题后的预期状态），并写明顶栏按钮的 `aria-pressed={isTasksRailVisible}` 与点击切换规则。

#### `R1-W3` [WARNING] 就地详情内「打开目标全景图」与现有 Web `TaskDetailDrawer` / iOS `TaskNodeView` 导航结构存在断口

- **位置**：`design.md`「可复用能力」L39–L40、「关键决策 4」L108–L112。
- **证据**：
  1. **Web (`src/IM/frontend/src/features/tasks/task-detail-drawer.tsx:231-251,554-568,624-632`)**：
     - 子节点（`isChildOfGoal`）通过顶部的 `tasks-goal-crumb` 调用 `onOpenGoal(graph.graph_id)`；但多节点根节点（`isGoalRoot && !isChildOfGoal`）顶部**没有** `onOpenGoal` 按钮，只能通过底部的 `{node.mode !== "none" && <button onClick={() => onEnter(node)}>` 进入全景图（且 `expandGoal` 在 L562 也调用 `onEnter(node)`）。
     - 若向原地弹出的 `TaskDetailDrawer` 传入 `returnChatId`（以便复用链接），L239–L246 会在已处于聊天页的抽屉顶部渲染一条多余的「← 返回聊天」链接；反之若不传 `returnChatId`，则 `onOpenGoal` 与 `onEnter` 必须显式拼入 `taskGraphUrl(graph.graph_id, scopeId, nodeId, currentConversationId)`，才能让 `/tasks/:graphId` 保留返回当前聊天的导航入口（满足 `spec.md:139`）。
  2. **iOS (`src/IM/ios/NanoIM/Features/Tasks/TaskGraphView.swift:589-605,722-725,851-853`、`ChatInfoView.swift:85-94`)**：
     - `TaskNodeView:591` 的「所属目标」胶囊依赖调用方传入 `onOpenGraph`（不传则点击无反应），且 `design.md:112` 未说明在 `ConversationTasksView` Sheet 的 `NavigationStack` 内是直接 push `TaskGraphView`（天然支持系统返回至任务/关闭 Sheet 回到聊天）还是先关闭 Sheet 再走 `openURL(/tasks/:graphId)` 弹第二层 `taskLink` Sheet。
     - `TaskNodeView:852` 写死了 `ToolbarItem(placement: .confirmationAction) { Button("关闭") { dismiss() } }`（原设计面向独立 `.sheet` 呈现）。当 `TaskDetailLoader` 被 **push** 进 `ConversationTasksView` 的 `NavigationStack` 后，顶栏会同时出现左侧 `< 本会话任务` 与右侧 `关闭` 两个都仅 pop 一层的控件，且若 `ConversationTasksView` 自身内部自带 `NavigationStack`，被 `ChatInfoView` 用 `NavigationLink` push 时还会造成嵌套 `NavigationStack`。
- **未修后果**：Web 打开多节点目标根节点无法正确带 `return_chat` 跳转全景图或在聊天抽屉内出现冗余返回链；iOS 子节点点所属目标无响应、详情页双返回/关闭按钮困惑，或从群详情进入时触发 SwiftUI 嵌套 `NavigationStack` 布局异常。
- **修订方向**：
  - Web：在 `design.md` 明确 `ConversationTasksPanel` 向 `TaskDetailDrawer` 传 `returnChatId={undefined}`（避免抽屉内冗余「← 返回聊天」），同时 `onOpenGoal` 与 `onEnter` 均统一关闭抽屉并 `navigate(taskGraphUrl(graph.graph_id, targetScopeId, targetNodeId, conversationId))`；若对多节点根节点也希望顶部/底部文案明确可辨认为「打开目标全景图」，明确复用既有 `tasks.enter` 或增补显式入口。
  - iOS：明确 `ConversationTasksView` 不内嵌 `NavigationStack`（由 `ConversationView` 的 `.sheet` 外层包裹 `NavigationStack`，`ChatInfoView` 的 `NavigationLink` 直接 push 复用）；明确详情页「打开目标全景图」在同一 `NavigationStack` 内 push `TaskGraphView`（并传入 `onOpenGraph` 与 `onReference`）；为 `TaskNodeView` 增加呈现态参数（如 `showsDismissButton: Bool = true`），被 push 时隐藏冗余「关闭」按钮。

#### `R1-W4` [WARNING] Runbook 未按项目规范对齐日常验收模板（`--profile daily`），且必验旅程所需账号/会话夹具前置未落实

- **位置**：`design.md`「本次审查安排」L207–L208、「Runbook for Reviewer」L232–L245。
- **证据**：
  - `docs/development/frontend-experience.md:25-27` 明确要求：「常规真实产品验收复用固定日常模板（`--profile daily`），每个需求独立启动。runbook 只列本次需补充的角色、数据、权限或专项 profile……从必验旅程确定账号、凭据、测试租户、外部对象、权限或硬件的来源和可用性；没有则写“无”。未落实的必验资源阻塞 Gate 2」。
  - `design.md:236,241` 写的是默认 `./scripts/e2e-up.sh`（不含 `--profile daily` 的固定 PA + P/E/Q 阵容），且 L244 未说明如何准备 M1/M2 退出标准中明确要求实测的夹具：PA 私聊、真人 1 对 1 私聊（需第二个真人账号）、未加入公司公开群、已解散只读历史群、跨群编辑后源群收紧权限任务，以及切号/移出私密群验证账号。
- **未修后果**：实施验收与独立 `product-journey-review` 时缺少现成 PA 与多角色会话环境，导致 reviewer 临时手造环境、遗漏部分必验旅程或浪费验收轮次。
- **修订方向**：将 Runbook 启动命令改为 `./scripts/e2e-up.sh --profile daily`（引用本轮 `.e2e-daily.json` 获取主账号、PA 与群聊凭据），并补充本次需通过 IM API / 测试种子脚本额外准备的最小测试夹具清单（第二名真人账号与真人私聊、未加入公开群、已解散只读群、跨群活动与权限收紧样例），同时明确 M2 模拟器运行时检查命令（如 `xcrun simctl list devices available`）。

---

### Recommendations

- **`R1-R1`（后端上限保护策略）**：`design.md` Decision 1 L94 提到单会话任务极多时可设服务端上限（如 500 节点）。建议若加截断上限，优先按「前 5 类活跃状态优先保留，再按 `updated_at DESC` 截断」而非纯按时间截断，避免长历史会话的大量旧 `done`/`closed` 节点挤掉仍在推进中的较早活跃任务导致顶部活跃数偏小。
- **`R1-R2`（Web 窄屏覆盖层与顶栏激活态细节）**：现有 `task-graphs.css:399` 的 `.group-task-panel` 在 `<768px` 下为 `inset: 48px 0 0`；由于新版 `ConversationTasksPanel` 自带完整头部与关闭按钮，建议移动端全覆盖（`inset: 0`）避免顶部露出半截旧聊天标题栏形成双顶栏；桌面端顶栏任务按钮激活态可沿用 `.chat-thread-follow[aria-pressed="true"]` 一致的 `--im-accent` 样式，保持视觉语言统一。

### Author Resolutions (Round 1)

- **`R1-C1` [CRITICAL]** — `accepted`
  - **依据**：核实 `apps/im-server/src/task-graphs.ts:844-845,960,1068-1074`、`src/IM/frontend/src/features/chat/components/message-pane.tsx:468-471`、`src/IM/frontend/src/features/tasks/task-graphs-page.tsx:384-405` 及 `task-detail-drawer.tsx:645-660`，确认省略 `conversation_id` 会清空 `last_chat_id`、`draftSeed` 为覆盖语义且 `onDiscuss` 强依赖 `node.last_chat_id`。
  - **修改位置**：`design.md`「现状分析」「可复用能力」「关键决策 4」「接口与数据流 §3」「五端对齐矩阵」「风险与回退」「Milestones (M1/M2)」，明确会话内可写时透传 `conversation_id`、`TaskDetailDrawer` 以 `node.last_chat_id ?? graph.conversation?.id` 触发 `onDiscuss`，以及 Web 统一通过 `composerStoreFor` + `editComposerDraft` 无损追加草稿。
- **`R1-W1` [WARNING]** — `accepted`
  - **依据**：核实 `apps/im-server/src/task-graphs.ts:1459-1521`，确认 `focus.sectionFor` 的 `!hasChildren` 过滤与 `in_review` 缺 `assignee` 均与会话面板保留父子节点的目标冲突。
  - **修改位置**：`design.md`「可复用能力」「关键决策 1」「关键决策 2」「接口与数据流 §1」「Milestones (M1)」，明确独立 `isNodeForMe` 逐态规则表（以 `doc.conversation_id` 判定 `isOwnPrivateOrAgentDirect`、多节点根对齐 `goalInScope`、`in_review` 含 `isMe(n.assignee)`）、`updated_at` 取 `maxIso` 与节点级 `proposed_for_user_id`/`wait` 防串染。
- **`R1-W2` [WARNING]** — `accepted`
  - **依据**：核实 `chat-workspace-page.tsx`、`message-pane.tsx` 与 `ConversationView.swift` 对 `is_observer` / `external_source` 的显式隔离，以及桌面端 `threadLocator` 与持久化偏好的交互边界。
  - **修改位置**：`design.md`「既有约束」「关键决策 3」「接口与数据流 §3」「五端对齐矩阵」「Milestones (M1/M2)」，统一 Web/iOS 普通会话谓词 `!conversation.is_observer && !conversation.external_source`，并显式分离 `desktopOpen` 与派生 `isTasksRailVisible` 的完整状态转换规则。
- **`R1-W3` [WARNING]** — `accepted`
  - **依据**：核实 `task-detail-drawer.tsx:231-251,624-632` 与 `TaskGraphView.swift:591,852` / `ChatInfoView.swift:85-94`。
  - **修改位置**：`design.md`「可复用能力」「关键决策 4」「五端对齐矩阵」「Milestones (M1/M2)」，明确 Web 传 `returnChatId={undefined}` 且 `onOpenGoal`/`onEnter` 均带 `return_chat` 跳转全景图；明确 iOS `ConversationTasksView` 不内嵌 `NavigationStack`、`TaskNodeView` 增加 `showsDismissButton` 参数并同栈 push `TaskGraphView`。
- **`R1-W4` [WARNING]** — `accepted`
  - **依据**：核实 `docs/development/frontend-experience.md:25-27` 对 `--profile daily` 与验收前置夹具的要求。
  - **修改位置**：`design.md`「本次审查安排」「Runbook for Reviewer」「Milestones (M1/M2)」，改为 `./scripts/e2e-up.sh --profile daily` 并列出 4 项最小补充夹具与 `xcrun simctl list devices available` 检查。
- **`R1-R1` [Recommendation]** — `accepted`
  - **修改位置**：`design.md`「关键决策 1」「接口与数据流 §1」「Milestones (M1)」，采用前 5 类活跃态优先保留的 500 条上限保护。
- **`R1-R2` [Recommendation]** — `accepted`
  - **修改位置**：`design.md`「关键决策 3」「五端对齐矩阵」，明确 Web 窄屏全屏覆盖 `inset: 0` 与桌面端顶栏按钮激活态复用 `.chat-thread-follow[aria-pressed="true"]`。


---

## Round 2

### Metadata

- **reviewer**: `change-design-reviewer` (Gate 2 independent subagent，与 Round 1 同审者)
- **target**: `docs/changes/feat-887-conversation-tasks-panel/` (`design.md` 修订段与 `design-review.md` Round 1 Author Resolutions；`spec.md`、`specs/im/task-graphs.md`、`specs/im/ios-client.md`、`milestones/` 未变更)
- **review_mode**: `delta`
- **mode_reason**: 需求首文档、delta-spec 与 Milestone 拆分结构未发生变更，本轮改动均为有界设计修订（逐条响应 Round 1 的 `R1-C1`、`R1-W1`–`R1-W4` 与 `R1-R1`–`R1-R2`）。采用 `delta` 模式核实全部历史问题闭环并排查修订波及面，未受影响域保留 Round 1 证据。
- **started_at**: `2026-12-07T19:07:40+09:00`
- **completed_at**: `2026-12-07T19:08:46+09:00`
- **duration**: `1m 6s`

### Verdict

**Approved** (`0 CRITICAL` / `0 WARNING` / `0 Recommendations`)

Round 1 全部 1 项 CRITICAL、4 项 WARNING 及 2 项 Recommendations 均已在 `design.md` 中完整闭环，修订内容与现有代码组装入口（`task-graphs.ts`、`chat-workspace-page.tsx`、`message-pane.tsx`、`task-detail-drawer.tsx`、`task-graphs-page.tsx`、`ConversationView.swift`、`ChatInfoView.swift`、`TaskGraphView.swift`）及项目验收规范一致，未引入新冲突或文档完整性问题。Gate 2 设计审查通过，可进入实施阶段。

---

### Coverage 与证据

1. **本轮变化与波及面核对**
   - **写入上下文与无损草稿追加（`design.md` L15,L19,L21,L25,L40–L42,L129–L135,L204–L216）**：核实 Web/iOS 就地 `apply` 仅在当前会话 `can_write === true` 时透传 `conversation_id`（与 `apps/im-server/src/task-graphs.ts:844-845,960,1068-1074` 完全契合，避免误清 `last_chat_id` 或在只读会话触发 `this.writable` 拒写）；Web 引用回聊已彻底放弃覆盖式 `draftSeed`，统一改走 `composerStoreFor(userId)` + `editComposerDraft`（含 `threadDraftKey` 同会话/跨群无损追加），且 `TaskDetailDrawer` 以 `node.last_chat_id ?? graph.conversation?.id` 判定讨论入口，闭合了全局编辑后按钮消失断口。
   - **后端聚合口径、时间戳合并与活跃优先上限（`design.md` L38,L90–L112,L152–L160）**：核实新增独立 `isConversationNodeForMe(...)` 已给出完整 9 态 + 多节点根节点判定表，且严格基于 `doc.conversation_id` 判定 `isOwnPrivateOrAgentDirect`、不应用 `focus` 的 `!hasChildren` 隐藏、补齐 `in_review` 的 `isMe(n.assignee)`；并集去重统一取 `maxIso(n.updated_at ?? doc.updated_at, activityRow?.updated_at)`；节点级 `proposed_for_user_id`/`wait` 防 `root` 串染；500 条上限按前 5 类活跃态优先保留再按 `updated_at DESC` 截断。
   - **全端普通会话边界与桌面右栏状态机（`design.md` L31,L56–L58,L114–L127,L190–L194,L228,L231）**：核实 Web 与 iOS 统一收敛至 `!conversation.is_observer && !conversation.external_source`；桌面端状态机严格区分持久化 `desktopOpen` 与派生 `isTasksRailVisible = !isMobile && isEligibleConversation && !hasOpenThread && desktopOpen`，完整定义 5 条转换路径（打开话题不破坏 `desktopOpen`、话题态点顶栏按钮调用 `closeThread()` + `desktopOpen = true`、关闭话题平滑恢复、切入非普通/失权会话隐藏不污染偏好），且窄屏全覆盖 `inset: 0`、顶栏激活态复用 `.chat-thread-follow[aria-pressed="true"]`。
   - **Web/iOS 全景图入口与原生嵌套导航（`design.md` L21,L24–L25,L41–L42,L132–L139,L228,L231）**：核实 Web 传 `returnChatId={undefined}` 且 `onOpenGoal`/`onEnter` 统一携带 `return_chat` 跳转 `/tasks/:graphId`；iOS `ConversationTasksView` 不自建 `NavigationStack`（Sheet 外层包裹、`ChatInfoView` 直接 push 复用），`TaskNodeView` 通过 `showsDismissButton: Bool = true` 在 push 态隐藏重复「关闭」按钮，并通过 `onOpenGraph` 同栈 push `TaskGraphView`。
   - **Runbook 与 Milestones 投影（`design.md` L238–L240,L264–L290）**：已切换至 `./scripts/e2e-up.sh --profile daily` + `.e2e-daily.json`，列清 4 类最小补充夹具与 M2 模拟器前置检查 `xcrun simctl list devices available`，且上述修订已同步投影至 M1/M2 `[worker]` 与 `[reviewer]` 退出标准。
   - **文档完整性核验**：运行 `python3 scripts/docs_check.py` 确认 `feat-887-conversation-tasks-panel` 无任何链接、格式或五端对齐矩阵报错（`CLEAN: no feat-887 issues in docs_check`）。

2. **未受影响域（保留 Round 1 证据）**
   - `spec.md` 需求与用户澄清约束（Q1–Q4、非目标）：`retained_from: Round 1`（文件未变更）。
   - `specs/im/task-graphs.md` 与 `specs/im/ios-client.md` delta-spec 锚点与 Scenario 保留：`retained_from: Round 1`（文件未变更，且 `design.md` 修订与 delta-spec 完全一致）。
   - 架构依赖边界（不触及 DSH/Node/PA/Channels）、Agent Context 与随包内置 Skills 无影响、原型边界判断、一次性部署迁移判定：`retained_from: Round 1`（本次修订未引入新依赖、新模型输入或新数据表）。

---

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核验依据 | 状态 |
|---|---|---|---|
| `R1-C1` [CRITICAL] | `accepted` | `design.md` L15,L19,L21,L25,L40–L42,L129–L135,L204–L216,L289–L290：已明确可写会话透传 `conversation_id`、`TaskDetailDrawer` 以 `node.last_chat_id ?? graph.conversation?.id` 判定讨论可用性、Web 全面改用 `composerStoreFor` + `editComposerDraft` 无损追加草稿（禁用覆盖式 `draftSeed`）并写入 M1/M2 单测与验收标准。 | **closed** |
| `R1-W1` [WARNING] | `accepted` | `design.md` L38,L90–L112,L152–L160,L252–L253,L289：已定义独立 `isConversationNodeForMe` 完整逐态与多节点根规则（按 `doc.conversation_id` 判定 `isOwnPrivateOrAgentDirect`、`in_review` 含 `isMe(n.assignee)`、不隐藏父节点）及并集 `updated_at = maxIso(...)` 规则，并投影至 M1 后端矩阵单测。 | **closed** |
| `R1-W2` [WARNING] | `accepted` | `design.md` L31,L56–L58,L114–L127,L190–L194,L228,L231,L289–L290：已统一 Web/iOS 普通会话谓词 `!conversation.is_observer && !conversation.external_source`，明确分离 `desktopOpen` 与 `isTasksRailVisible` 完整 5 条状态转换规则并覆盖单测与实测验收。 | **closed** |
| `R1-W3` [WARNING] | `accepted` | `design.md` L21,L24–L25,L41–L42,L132–L139,L228,L231,L289–L290：已明确 Web 传 `returnChatId={undefined}` 且 `onOpenGoal`/`onEnter` 统一带 `return_chat` 跳转全景；iOS `ConversationTasksView` 不内嵌 `NavigationStack`、`TaskNodeView` 增 `showsDismissButton` 并经 `onOpenGraph` 同栈 push `TaskGraphView`。 | **closed** |
| `R1-W4` [WARNING] | `accepted` | `design.md` L239–L240,L264–L284,L289–L290：Runbook 已切至 `./scripts/e2e-up.sh --profile daily` + `.e2e-daily.json`，列清 4 项最小补充夹具与 `xcrun simctl list devices available` 检查。 | **closed** |
| `R1-R1` [Recommendation] | `accepted` | `design.md` L95,L152,L289：已采纳前 5 类活跃态优先保留的 500 条上限保护并纳入后端单测。 | **closed** |
| `R1-R2` [Recommendation] | `accepted` | `design.md` L119,L126,L228：已采纳窄屏全覆盖 `inset: 0` 与顶栏激活态复用 `.chat-thread-follow[aria-pressed="true"]`。 | **closed** |

---

### Issues

无。

---

### Recommendations

无。
