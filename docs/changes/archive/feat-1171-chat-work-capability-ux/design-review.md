# Design Review: feat-1171-chat-work-capability-ux

## Round 1

- **Reviewer**: Independent Gate 2 Design Reviewer (Antigravity, `change-design-reviewer` + `frontend-experience-review` design mode)
- **Target**: `docs/changes/feat-1171-chat-work-capability-ux/` (`spec.md`, `design.md`, `prototype.html`, `specs/im/{agent-work,agents-nodes,web-chat-ux}.md`)
- **review_mode**: `full`
- **mode_reason**: Round 1 full design review, with explicit user mandate to heavily scrutinize product design, UX rationality, permission consistency, visual affordances, and real codebase/spec grounding.
- **started_at**: `2026-12-26T12:00:06+09:00`
- **completed_at**: `2026-12-26T12:06:20+09:00`
- **duration**: `6m 14s`

### Verdict

**Issues Found** — **4 CRITICAL / 4 WARNING** (plus 3 optional Recommendations).

方案的大方向（过滤 Global/PA 下必错的 `/new`、区分能力页锁定工具与修复插件页文案、对齐双 Work 视图 Owner 权限并替换 Full Work 灰色僵尸审批卡）切中了真实痛点，也遵守了用户「不在聊天输入框新增停止按钮」的硬约束。但在核对真实产品组件树、后端权限与 Work 载荷契约、设计系统视觉规范以及原型走查证据后，发现 **4 个会让下游实现直接走偏或导致产品体验违背预期的 CRITICAL 问题**，以及 **4 个需在 Gate 2 收口的 WARNING 问题**。

---

### Coverage 与证据

#### 1. 现状断言与产品组装入口核实

逐项从真实入口源码核验（非仅查引用行）：

- **聊天 `/` 斜杠补全链路**：`ChatWorkspacePage` (`src/IM/frontend/src/features/chat/chat-workspace-page.tsx:565-670`) → `MessagePane` (`message-pane.tsx:663-686, 725`) → `MessagePaneComposerHost` (`message-pane-composer.tsx:17-120`) & `ThreadColumn` (`thread-column.tsx:1411-1436`) → `ChatComposer` (`chat-composer.tsx:300-350`) → `SlashPicker` (`slash-picker.tsx:66-82`) → `filterSlashCandidates` (`slash-candidates.ts:311-351`)。后端 Global `/new` 拒绝确认见 `packages/personal-assistant/src/global-agent.ts:854`（`全局模式不支持按聊天重置`），SingleThread 放行见 `packages/personal-assistant/src/single-thread.ts:247-271`。
  - **缺口**：`design.md` 漏掉了中间转发层 `message-pane.tsx` 与 `message-pane-composer.tsx`，且未看到 `slashMatch` 是在 `ChatComposer` 内部随草稿实时计算的，无法仅从上层传单个静态布尔 `allowNewCommand` 处理群聊 `@Agent /`；同时漏查 `chat-composer.tsx:316-324` 的 `directControlCommand` 绕过与 `leadingAgentIds` 多提及场景（见 `R1-C4`）。
- **能力管理页工具锁定态与插件页说明**：`agent-create-page.tsx:1008` 与 `agent-detail-page.tsx:2429` 均通过 `PillSelector` (`pill-selector.tsx:97`) → `AccessRow` (`access-list.tsx:48-65`) 渲染工具开关；点击拦截与 2 秒轻提示在 `capability-editor.tsx:175-260` 与 `packages/product-contracts/src/capabilities.ts:384-396` 实现；插件页说明在 `agent-plugins-panel.tsx:125` 读取 `agents.plugins.scopeHelp`（实际在 `zh.json:1413`、`en.json:1421`，非 `design.md` 所写 1398 行）。
  - **缺口**：遗漏了第三类同样会被点击拦截的锁定工具 `required_by_feature`，以及插件工具在 `plugin_manager` 关闭时的「已关闭且锁定」状态；原型和设计错误采用绿色开关而非 Crewden 实际的 `--im-accent` 紫色视觉系统；且 M1 漏掉了 `agent-create-page.tsx` 与 `agent-detail-page.tsx`（见 `R1-C3`）。
- **Sidebar Work 候选、权限与跨会话审批文案**：`use-chat-artifacts.ts:75-115` → `ArtifactWorkspaceProvider` (`artifact-context.tsx:155, 518`) → `ArtifactPanel` (`artifact-panel.tsx:713, 845`) → `SidebarAgentWorkView` (`sidebar-agent-work-view.tsx:452-532, 1066-1078, 1428-1439, 1596-1710, 1954-2025`)；另有头像名片入口 `identity-card-popover.tsx:774`。后端权限真源核实见 `apps/im-server/src/work.ts:1286, 1381-1455` 与 `apps/im-server/src/identity.ts:244-250`（`canViewAgentWork`）。
  - **缺口**：`SidebarAgentWorkView` 根本未接收当前左侧会话上下文（会话 ID / 类型 / 是否为当前 Agent 的 1:1 私聊），`SidebarActivityGroup` 也未接收 `canManage`；三处 Owner 判定未统一复用 `isOwnedAgentContact`（见 `R1-C2`、`R1-W4`）。
- **Full Work 只读审批条与 Owner 常规停止**：真实路由 `/settings/agents/:id?view=work` 的实际挂载入口有两个——`agent-profile-page.tsx:118-150`（含 Owner 直接访问 `?view=work` 与所有非 Owner 访客）和 `agent-detail-page.tsx:2153`（Owner 从详情页切到工作 Tab）。`AgentWorkPanel` (`agent-work-panel.tsx:229, 495-530, 855`) 当前既无 `canManage` prop，也未透传至 `Turn`。后端 `worker-permission-cards.ts:17-67`、`worker-approvals.ts:89-97`、`local-work-projection.ts:411-416` 与 `work.ts:1457-1499` 确认 Work `permission` item 载荷并不保证携带 `conversation_id`，且历史残留 `status: "pending"` 记录在聊天中无对应活跃审批卡。
  - **缺口**：`canManage` 未接线、目标聊天解析与历史残留 `pending` 区分未闭合、停止 API 名与 `waiting_permission`/子执行/重试 `TurnStop` 关系均未收口（见 `R1-C1`、`R1-W4`）。

#### 2. 前端体验审查（`frontend-experience-review` 设计模式）

实查原型 `prototype.html` 与两张走查截图（`scratch/proto-shots/1171-owner-group-v2.png`、`scratch/proto-shots/1171-non-owner-admin.png`），按共同判断标准与 `frontend-experience-cases.md` 裁决：

- **工具锁定态（Fail — 设计缺陷 + 视觉系统不一致）**：
  - 现有视觉语言（`skill-source-selector.css:38`、`agent-plugins-panel.tsx:89`）统一以 `--im-accent`（紫色）表达开启态，原型却改用绿色 `#16a34a` / `#86efac`，并将其写进 M1 实施标准，破坏全产品一致性；
  - 锁定开关设置 `cursor: not-allowed` 与「仍可点击查看 2 秒来源轻提示」语义矛盾；
  - 只标「基础 / 插件」而不标 `required_by_feature`（如 `task_graph`、`plugin_manager`、`skill`、`schedule_*`），会让「有锁不可关、无锁可自由关」的心智模型直接失信；
  - 亦未覆盖 `plugin_manager` 关闭时插件工具的「关闭且锁定」态。
- **Full Work 只读审批条与工具栏停止（Fail — 信息/路径未闭合 + 操作权重未校核）**：
  - 用紧凑只读审批条取代灰色不可点 `PermissionCard disabled` 方向正确，视觉上明显轻量化；
  - 但未区分「当前活跃待确认（节点在线且本轮 `waiting_permission`）」与「历史已结束/离线轮次残留的 `status: "pending"`」，对历史残留仍高亮琥珀色并展示「前往聊天处理 →」会把 Owner 导向无审批卡的空聊天；
  - Full Work 页面顶部导航右侧已有 Owner 的「重启 / 停用」（`AgentLifecycleAction`），工具栏新增红色 `■ 停止` 紧邻其下，同时重试折叠区又有 `TurnStop`（`停止本轮`），未对齐文案区分（「停用」vs「停止本轮」）与重试态下的重复停止入口去重。
- **Sidebar Work 底部文案与跨会话提示（Inconclusive / 需修订）**：
  - Owner 底部改为「实时工作流」与「停止」并列、非 Owner 隐藏停止按钮并标「只读工作流 · 仅查看」消除了自相矛盾，方向合理；
  - 但未说明原 `<Eye />` 图标在 Owner 态的去留、未核实 `isDrawer`（窄屏抽屉）与 `stopped` 态文案，且两张原型截图版本不一致（`1171-non-owner-admin.png` 仍为 v1 灰开关），未走查标注开启态、审批终态、私聊态、轻提示不挤位、停止确认弹窗与窄屏 `390×844` / 侧栏 `420px`。

#### 3. 架构与复用判断

- **Owner 权限真源应统一复用 `isOwnedAgentContact`**：`src/IM/frontend/src/features/settings/agents/agent-ownership.ts` 已集中处理 `owner_user_id === user.id` 与遗留账号 `owner_id !== user.id` 的等价判断；`use-chat-artifacts.ts`、`sidebar-agent-work-view.tsx:523`、`AgentProfilePage` 不应维护三套手写比对。
- **双 Work 视图的停止状态机应抽取共享模块而非双写**：`sidebar-agent-work-view.tsx`（2033 行）已有冻结目标快照 + `workHttp.stop`/`workHttp.cancel` 双路派发 + 6 态横幅 + `pending` 复查 + 确认弹窗。抽为共享 hook/组件放入 `agent-work-controls.tsx` 后，Full Work 与 Sidebar Work 行为天然一致，且还能减少超限文件 `sidebar-agent-work-view.tsx` 的行数，而非在两处维护漂移实现。
- **800 行源码门禁**：抽离 `agent-work-controls.tsx` 思路正确，但 M1 范围需补齐实际被修改的接线文件（`message-pane.tsx`、`message-pane-composer.tsx`、`agent-profile-page.tsx`、`agent-detail-page.tsx`、`agent-create-page.tsx`、`artifact-context.tsx`、`artifact-panel.tsx`），其中 `agent-detail-page.tsx`（2695 行）和 `artifact-panel.tsx`（1021 行）也是存量超限文件，须保持净增量最小（<= 0 或控制在最小单行透传）。

#### 4. 用户约束、Delta-Spec、审查安排与 Milestone 核对

- **用户约束**：严格遵守了「不在聊天输入框新增停止按钮」「不修改后端审批协议」「纯前端可控回退」。
- **Delta-Spec**：三份 delta-spec 虽锚定了真实 canonical 文件与 Requirement 标题，但 `MODIFIED Requirements` 均丢弃了原有仍适用的 Scenario 与规范段落，且部分新条款挂在标题范围过窄的旧 Requirement 下（见 `R1-W1`）。
- **审查安排与五端矩阵**：`change-code-review`、`frontend-experience-review`、`product-journey-review` 组合覆盖得当，五端矩阵对 `Web / Desktop / iOS / Node` 判定成立；但**关键旅程录屏**判为「不录」与本单动态交互验证需求（2 秒浮层轻提示不挤位、停止确认与状态回流、斜杠过滤动态切换）及 `docs/development/journey-recording.md` 规范不符（见 `R1-W3`）。
- **Milestone**：M1 范围漏列 7 个必改接线文件，退出标准未覆盖上述闭合点与共享视觉契约修正。

---

### Issues

#### `R1-C1` [CRITICAL] Full Work `WorkPermissionNotice` 跳转数据流、`canManage` 接线、历史残留 `pending` 区分及停止 API 契约均未闭合

- **位置**：`design.md`（现状分析、关键决策 2、接口与数据流、Milestones M1）、`spec.md`（场景 4、验收标准 4）、`specs/im/agent-work.md`
- **证据**：
  1. **`canManage` 缺失真实入口接线**：`AgentWorkPanel`（`src/IM/frontend/src/features/settings/agents/agent-work-panel.tsx:229`）仅接收 `{ agentId, agentName, agentStatus }`，后端 `workHttp.view` 返回体也不含 `can_manage` 或 `owner_id`。真实访问 `/settings/agents/:id?view=work` 时由 `agent-profile-page.tsx:118-150`（Owner 与访客均走此分支）或 `agent-detail-page.tsx:2153`（Owner 从详情页切工作 Tab）挂载 `AgentWorkPanel`，但两者均未在 `design.md` 或 M1 文件范围中接线。
  2. **「前往聊天处理 →」无法仅靠 `request.conversation_id` 闭合，且未区分历史残留 `pending`**：
     - 核查 `packages/personal-assistant/src/worker-approvals.ts:89-97`、`apps/node/src/local-work-projection.ts:411-416`、`src/IM/frontend/src/features/settings/agents/agent-work-panel.test.tsx:408,479`：Work 轨迹中的 `item.kind === "permission"` 载荷并不保证携带 `conversation_id` 或 `message_id`；外部 Worker 审批卡实际由 `apps/im-server/src/worker-permission-cards.ts:17-67` 投递到 Owner 与该 Agent 的 1:1 原生私聊。`design.md` 未定义 `request.conversation_id` 缺省时如何定位该 1:1 私聊（如何从 `namesQuery` 筛出严格 2 人、非外部影子、未解散的 Owner DM；若尚未存在或未加载时按钮是降级创建/隐藏还是提示）。
     - 核查 `docs/specs/im/agent-work.md:72-78` 与 `apps/im-server/src/work.ts:1461-1486`：Global Agent 的主执行早已不产出活跃聊天审批卡（`chat-streaming.ts:140`），历史 Work 日志中可能残留旧版 `status: "pending"` 的 `permission` 条目（对应轮次已结束、或节点已离线、或 `request_ended`）。若仅凭 `request.status === "pending"` 就渲染黄色「等待工具审批」和「前往聊天处理 →」，会把 Owner 骗去一个根本没有待审批卡片的聊天。必须按**轮次活跃态（`online && ["running", "waiting_permission"].includes(turn.status)` 且记录未终态/未过期）**与**历史残留态（明确展示为“已结束/已失效的旧审批记录”或中性只读态，不给跳转按钮）**严格区分！
  3. **停止 API 与状态契约和真实实现不符**：`design.md` 声称复用 `stopWorkExecution` / `cancelAgentWork` / `stopAgentWork`（在 `agent-work-api.ts` 中均不存在；实际为 `@nano/product-contracts/im-work-http` 的 `workHttp.stop` 与 `workHttp.cancel`，见 `sidebar-agent-work-view.tsx:1614-1641`）；且工具栏停止显示条件漏掉了 **`waiting_permission`（助手卡在等待审批时 `isWorking` 仍为真，恰恰是 Owner 最需要停止的场景）**、`!lifecycle_disabled && !lifecycle_stopping` 排斥、子执行视图 (`saved.selected`) 与 `nativeMode` 下的显隐约束，以及 `stopping / stopped / ended / stale / pending(可复查) / forbidden` 反馈横幅。
- **未修后果**：实施者无法在真实入口拿到 `canManage` 与目标聊天链接；Owner 点「前往聊天处理 →」可能无处可跳或跳进无审批卡的空会话；助手处于 `waiting_permission` 时无法停止，或工具栏停止与已有后端 `workHttp.cancel`/`stop` 协议脱节。

#### `R1-C2` [CRITICAL] Sidebar Work 缺少当前会话上下文与 `canManage` 透传，无法实现跨会话待审批提示与非 Owner 访客文案

- **位置**：`design.md`（现状分析、架构总览、Milestones M1）、`spec.md`（场景 3、验收标准 3）、`prototype.html:386-391`
- **证据**：
  1. `SidebarAgentWorkViewProps`（`src/IM/frontend/src/features/chat/artifacts/sidebar-agent-work-view.tsx:1428-1439`）目前只有 `{ source, isDrawer?, onNavigateFullWork? }`，调用方 `artifact-panel.tsx:845` **既未传入当前左侧会话的 `conversationId` / `conversationType`，也未传入「当前左侧会话是否为该 Agent 的 1:1 私聊」**。
  2. 在 `ArtifactWorkspaceProvider`（`artifact-context.tsx:136`）中只存了 `conversationId`，未暴露当前会话是否为群聊或参与成员信息；而且**仅判断“群聊 vs 私聊”仍不够准确**——若用户左侧打开的是与助手 A 的 1:1 私聊，右侧 Work 标签切到了助手 B，此时左侧同样**不是**助手 B 的审批所在会话，说“请在左侧聊天处理”同样是错的！正确判定条件是：**左侧当前会话恰好是当前用户与 `source.agentId` 的 1:1 原生私聊**。
  3. `SidebarActivityGroup`（`sidebar-agent-work-view.tsx:1066-1078`）当前未接收 `canManage`（`prototype.html:386-391` 已要求非 Owner 访客看到「等待管理者审批：\<toolName\>（将由助手管理者在其私聊处理）」而非催促访客自己去私聊处理），而 `design.md` 正文与 M1 文件列表既未列出 `artifact-context.tsx` / `artifact-panel.tsx`，也未把 `canManage` 与会话匹配态接入 `SidebarTurnSection` → `SidebarActivityGroup`。
- **未修后果**：实施时要么被迫在超限文件 `sidebar-agent-work-view.tsx` 中做脆弱的 cache 猜测、要么无法准确区分“在助手自己的私聊 / 在其他私聊 / 在群聊 / 非 Owner 访客”，导致误导文案仍在跨助手私聊或非 Owner 场景复现。

#### `R1-C3` [CRITICAL] 能力管理页「锁定态」遗漏 `required_by_feature` 工具与“已关闭但锁定”插件工具，且视觉配色违背产品现有设计系统

- **位置**：`design.md`（现状分析、关键决策 3、前端原型、原型走查、Milestones M1）、`spec.md`（场景 2、验收标准 2）、`prototype.html:120-137, 245-268`、`specs/im/agents-nodes.md`
- **证据**：
  1. **锁定类别不完整导致心智模型破产**：实查 `packages/product-contracts/src/capabilities.ts:384-396` 与 `capability-editor.tsx:175-186`，工具列表中点击后会被拦截并弹 2 秒轻提示的有**三类**工具，而非仅固定 + 插件两类：
     - ① 基础固定工具（`fixed_capability`）；
     - ② 工作区插件工具（`provided_by_plugin`，以及当 `plugin_manager` 关闭时处于**未启用且锁定**态的 `plugin_requires_manager`）；
     - ③ **已启用 Feature 依赖的工具**（`required_by_feature`，例如默认开启的 `intelligent_ui` 锁定 `skill`、`plugin_management` 锁定 `plugin_manager`/`cordis_inspect_*`、`task_graph` 锁定 `task_graph`，开启 `cron_scheduling` 时锁定 `schedule_*`，开启 `computer_use` 时锁定 `computer_use`）。
     若列表给 `send_message`（基础）与 `github_create_pr`（插件）加锁，却把同样点不动的 `task_graph`、`plugin_manager`、`skill` 显示为普通无锁亮色开关，用户点击时仍会被拦截弹“请先关闭「…」”，直接打破「有锁 = 受控不可直关，无锁 = 可自由开关」的视觉承诺！
  2. **未覆盖「关闭且锁定」态**：当 Agent 关闭「插件开发与管理」/`plugin_manager` 时，已安装的工作区插件工具按 `docs/specs/im/agents-nodes.md:1098-1102` 展示为未激活（关闭）态，点击仍弹出 `pluginRequiresManager` 轻提示；当前设计只定义了 `on + locked` 样式，未定义 `off + locked` 的视觉表现与标签。
  3. **违反 Crewden 现有视觉设计系统与交互语义**：
     - 现有样式 `src/IM/frontend/src/features/settings/agents/skill-source-selector.css:38`（`.skill-toggle[aria-pressed=true] span { background: var(--im-accent); }`）与 `agent-plugins-panel.tsx:89` 全站开启开关统一使用主题紫色 `var(--im-accent)`；`prototype.html` 擅自改为绿色 `#16a34a`，且 `design.md` 原型走查将「柔和浅绿底 + 绿边」定为 M1 实施标准，导致工具开关与紧邻的 Skill 开关、插件开关配色割裂。锁定开启态应基于既有 `var(--im-accent)` 派生（如柔和浅紫底 + 边框 + 锁标），而非引入无关绿色系。
     - `prototype.html:129` 对锁定开关使用 `cursor: not-allowed`，与「点击触发 2 秒来源轻提示」的可点击交互自相矛盾（应使用 `cursor: help` 或常规 `cursor: pointer`，避免桌面端暗示点击无效）。
  4. **入口文件遗漏**：`spec.md` 覆盖创建页与编辑页，但 M1 范围漏掉了调用 `<PillSelector>` 的 `agent-create-page.tsx:1008` 与 `agent-detail-page.tsx:2429`（需将 `effectiveFeatures` / `catalog` 的依赖映射传入以计算 `required_by_feature` 锁定态与标签）。
- **未修后果**：用户在全量工具列表仍会撞上“没锁却关不掉”的 Feature 依赖工具，且工具列表视觉配色与相邻 Skill/插件列表冲突；创建页与编辑页接线不完整。

#### `R1-C4` [CRITICAL] 聊天 `/` 过滤 `/new` 存在组件数据流断点、多 `@提及` 误放行与 `directControlCommand` 行为未定义

- **位置**：`design.md`（现状分析、关键决策 4、接口与数据流、Milestones M1）、`spec.md`（场景 1、验收标准 1）
- **证据**：
  1. **组件树接线断点（无法由上层单布尔驱动 `@Agent /`）**：实际调用链为 `ChatWorkspacePage` → `MessagePane`（`message-pane.tsx:663, 725`）→ `MessagePaneComposerHost`（`message-pane-composer.tsx:17`）与 `ThreadColumn`（`thread-column.tsx:1411`）→ `ChatComposer`（`chat-composer.tsx:297-350`）→ `SlashPicker`。由于 `slashMatch`（含 `leadingAgentId` / `leadingAgentIds`）在 `ChatComposer` 内部由实时 `draft` 与光标位置计算，`ChatWorkspacePage` 无法提前算出单个布尔 `allowNewCommand` 来响应 `@单线程助手 /` vs `@全局助手 /` 的动态切换！应向下传递 `singleThreadAgentIds`（或 `agentWorkModes` / 会话参与者模式集合）至 `ChatComposer`（并补齐 `message-pane.tsx` 与 `message-pane-composer.tsx` 到 M1 范围），由 `ChatComposer` 基于当前 `slashMatch` 动态计算 `allowNewCommand` 并传给 `filterSlashCandidates` 与 `SlashPicker`。
  2. **多 `@提及` 群聊逻辑缺陷**：`slash-candidates.ts:237` 仅在 `leadingAgentIds.length === 1` 时设置 `leadingAgentId`，当混合群聊中用户输入 `@全局A @全局B /` 时，`leadingAgentIds = [A, B]` 但 `leadingAgentId = null`。按 `design.md` 关键决策 4（只看 `leadingAgentId`）会错误回退为全群判定并把 `/new` 放出来！应按 `leadingAgentIds.length > 0` 判断：**只要存在前导 Agent 提及，就仅检查 `leadingAgentIds` 中是否包含 `single_thread` Agent**（全为 `global` 时隐藏 `/new`）；当 `hasLeadingMention` 为真但仅 `@真人`（`leadingAgentIds.length === 0`）时的行为也需明确。
  3. **`directControlCommand` 未同步约束**：`chat-composer.tsx:316-324` 无条件将 `rawSlashMatch.prefix === "new"` 判为 `directControlCommand` 并关闭斜杠面板直接放行提交。当 `allowNewCommand === false`（Global/PA 会话）时，用户在输入 `/ne` 看到“无匹配”，多打一个 `w` 变成 `/new` 面板却突然消失、按 Enter 直接发出吃后端报错——设计必须明确 `directControlCommand` 对 `new` 是否受 `allowNewCommand` 门控（以及在 `allowNewCommand === false` 时输入 `/new` 应保持“无匹配”空态还是允许手动硬发）。
  4. **元数据冷启动抖动**：`useChatDirectory` 同时持有 `contactsQuery`（`publicAgents`）、`agentsQuery`（自有 Agent）和 `personalBinding`（PA 必为 `global`）。在单线程助手会话中若仅读 `publicAgents` 且未就绪时保守返回 `false`，目录返回瞬间列表首项会突然插入 `/new` 引起候选跳动；应合并 `publicAgents` + `agentsQuery` + `personalBinding` 并在未知回退策略上说明稳定性。
- **未修后果**：实施者按当前 `allowNewCommand?: boolean` 方案无法让群聊 `@Agent /` 实时工作；混合群聊多 `@全局助手` 会漏出 `/new`；`message-pane.tsx` / `message-pane-composer.tsx` 漏改导致编译或运行时断链。

---

#### `R1-W1` [WARNING] 三份 Delta-Spec 的 `MODIFIED Requirements` 丢弃了大量仍适用的既有 Scenario 与规范正文，且部分条目归属不匹配

- **位置**：`specs/im/agent-work.md`、`specs/im/agents-nodes.md`、`specs/im/web-chat-ux.md`
- **证据**：
  - `docs/specs/im/agent-work.md:39-78` 的 `工作轨迹保留可检查的执行明细` 原有 7 个 Scenario（含 `历史 Work 权限记录保持只读回看`），`specs/im/agent-work.md` 仅写了 1 个新 Scenario，丢失其余 6 个仍适用 Scenario；`docs/specs/im/agent-work.md:433-443` 标题仅指「对话右侧只读实时 Work 流」，`specs/im/agent-work.md` 把完整 Work 页的停止按钮也写进该条款且丢弃了原规范正文与原 Scenario。
  - `docs/specs/im/web-chat-ux.md:334-372` 的 `Web IM slash 面板发现并填写会话控制命令` 原规范正文无条件列举 `/new`、原 Scenario「群聊中从 slash 面板选择全体新会话」未限定 `single_thread`，而 delta-spec 既未保留其余 4 个仍适用的 Scenario（`/effort`、`@Agent /` 串联、跨归属成员、同名不同来源 Skill），也未修订原规范正文和单聊/群聊 `/new` Scenario 的前置条件，合并时会自相矛盾；`docs/specs/im/web-chat-ux.md:1335-1345` 同样丢失原正文与原 Scenario。
  - `docs/specs/im/agents-nodes.md:1083-1116` 的 `Agent 配置页展示 workspace 自动工具的实际可用状态` 原有 7 个 Scenario 与规范正文，delta-spec 仅保留 1 个 Scenario，且将非 workspace 的基础固定工具（及后续补入的 Feature 依赖工具）强行挂在仅写 `workspace 自动工具` 的 Requirement 下。
- **未修后果**：归档合并进 canonical spec 时会静默抹掉既有契约或造成同一 Requirement 内部前后矛盾，影响后续回归验收判定。

#### `R1-W2` [WARNING] 原型走查证据版本不一致、关键分支与视口未覆盖，且产品区混入评审说明文字

- **位置**：`prototype.html:243, 297`、`design.md`（前端原型 / 原型走查）、截图 `scratch/proto-shots/1171-owner-group-v2.png` 与 `scratch/proto-shots/1171-non-owner-admin.png`
- **证据**：
  1. 两张截图版本不一致：`1171-owner-group-v2.png` 是浅绿锁定开关（v2），`1171-non-owner-admin.png` 仍是灰色锁定开关（v1），且两者均未开启「标出本次新增」核对标注定位。
  2. 原型走查宣称「未验证项：无」，但实际缺少以下关键分支/视口证据：审批已结束态、1:1 私聊态、点击锁定开关弹 2 秒轻提示（及是否挤动布局）、点击停止弹出二次确认弹窗、窄屏 `390×844` 与侧栏 `420px` 宽。
  3. 产品区域混入评审/跨页说明：`prototype.html:243` 在能力管理卡片副标题中写「插件页同步修正说明：…」，`prototype.html:297` 在 Sidebar Work 顶栏副标题写「仅列出当前用户有权查看的全局助手（消除单线程/他人 PA 404）」（这不是真实产品打开某助手 Work 后的副标题，反而漏掉了 Sidebar Launcher 候选列表的真实展示）；同时未在原型中还原 `sidebar-agent-work-view.tsx:1956` 底部文字左侧的 `<Eye />` 图标，Owner 改为「实时工作流」时该图标是保留、替换还是隐藏未决。
- **未修后果**：原型无法作为 `must-match` 的可信视觉基线，实施者在图标、窄屏排版与次级状态上需要自行猜解。

#### `R1-W3` [WARNING] 关键旅程录屏计划写「不录」，与可见动态交互及 `docs/development/journey-recording.md` 规范不称

- **位置**：`design.md`（本次审查安排 — 关键旅程录屏）
- **证据**：
  - 按 `docs/development/journey-recording.md:10-12` 与 `docs/development/frontend-experience-cases.md#状态与布局`，小范围交互修正与“点击弹出 2 秒自动消失浮层且不挤动相邻控件”“点击停止弹出二次确认并更新状态”“跨页跳转至对应聊天”等动态交互过程**不能仅靠静止截图证明**，至少应安排短前后对照或代表性交互录屏。
  - `design.md` 直接写「不录」，未给 Stage 4 安排可复查的短交互录屏。
- **未修后果**：Stage 4 验收缺少动态反馈证据（浮层不挤位、无闪烁跳动、弹窗与跳转连贯性），易重演 `frontend-experience-cases.md` 中的静态截图漏检问题。

#### `R1-W4` [WARNING] Full Work「停止」与顶部「停用」操作权重/文案及重试区 `TurnStop` 重复入口未收口；Owner 权限判定未统一复用 `isOwnedAgentContact`

- **位置**：`design.md`（现状分析、关键决策 1/2、可复用能力）、`agent-profile-page.tsx:147`、`agent-detail-page.tsx:2131`、`agent-work-wait.tsx:66`、`use-chat-artifacts.ts:75-106`
- **证据**：
  1. **同页相似危险动作易混淆与重复**：Full Work 页顶栏右侧已常驻 Owner 的 `AgentLifecycleAction`（含「停用」/「重启」），若下方工具栏紧邻新增红色 `■ 停止`，两个字面高度相似的动作（「停用」vs「停止」）会令用户困惑（参见 `frontend-experience-cases.md#操作权重`）；且当主执行处于重试阶段时，重试详情折叠区里已有 `TurnStop` 的「停止本轮」按钮（`agent-work-wait.tsx:66`），届时同页会同时出现两个功能重叠的停止按钮。设计应明确：① 工具栏停止文案（如「停止本轮」或与侧栏统一，并明确区分于「停用助手」的视觉与确认说明）；② 工具栏停止与重试区 `TurnStop` 如何共存或收口（例如重试区不再重复或明确各自适用范围）；③ `saved.selected` 查看子执行或切到 `原生轨迹` 时工具栏停止按钮的显隐与目标语义，避免用户以为只停子执行却停掉整个主执行。
  2. **三处 Owner 判定未复用权威 helper**：`use-chat-artifacts.ts`（计划写 `(contact.owner_user_id ?? contact.owner_id) === selfUserId`）与 `sidebar-agent-work-view.tsx:523`（只查 `matched.owner_user_id === user.id`）均未复用已有的 `isOwnedAgentContact(contact, viewer)`（`src/IM/frontend/src/features/settings/agents/agent-ownership.ts`），在遗留账号 `owner_id !== user.id` 场景下会产生与后端 `profile(req, true)`（`p.owner_id === user.owner_id`）及 `AgentProfilePage` 不一致的权限误判；此外需确认 `contactsQuery` 是否在所有协作范围（含 `owner_only`）都返回当前用户自有的全局 Agent，避免误过滤合法候选。
  3. **双 Work 停止逻辑应共享单一实现**：建议将冻结目标快照、`workHttp.stop`/`workHttp.cancel` 派发、6 态横幅与二次确认弹窗抽为共享 hook/组件供 Full Work 与 Sidebar Work 共同调用，避免双份实现漂移，同时还能缩减超限文件 `sidebar-agent-work-view.tsx` 的体积。
- **未修后果**：Owner 在 Full Work 页可能混淆「停止」与「停用」或在重试态面对双停止入口；遗留账号 Owner 在侧栏 Work 可能被误判无管理权；双份停止实现日后极易漂移。

---

### Recommendations

- **`R1-R1`（Sidebar Work 跨会话待审批直达跳转）**：在群聊或非目标私聊中打开 Sidebar Work 且出现活跃 `pending` 审批时，既然 Full Work 已为 Owner 提供「前往聊天处理 →」，建议在 Sidebar Work 的待审批提示条也顺带提供轻量的「去私聊处理 →」跳转动作（点击直接切至与该助手的 1:1 私聊），避免 Owner 在聊天工作台内还要手动去左侧会话列表翻找。
- **`R1-R2`（能力页术语统一与过滤可发现性）**：统一插件页 `scopeHelp`（「停用或卸载」）与能力页轻提示 `agents.capabilityFeedback.providedByPlugin`（当前写“请在「插件」页关闭”）的动词表述，让跨页术语完全一致；另外全量工具列表的搜索框可顺带匹配来源标签或插件名，便于用户快速筛查某插件带来的工具。
- **`R1-R3`（修正 `design.md` 现状引用笔误）**：同步修正 `design.md` 中 `zh.json` 的实际行号（`1413`，非 `1398`）及停止接口实际引用（`@nano/product-contracts/im-work-http` 的 `workHttp.cancel` / `workHttp.stop`，非不存在的 `stopWorkExecution` / `cancelAgentWork`），避免误导 M1 实施者。


### Author Resolutions

- `R1-C1`: **accepted** — 已在 `spec.md`、`design.md`（现状分析、关键决策 #2/#3、接口与数据流、M1）与 `specs/im/agent-work.md` 中完整闭环：① `AgentWorkPanel` 由两个真实入口 `agent-profile-page.tsx`（经 `isOwnedAgentContact`）与 `agent-detail-page.tsx`（`true`）接入 `canManage` 并透传至 `Turn`，两文件均纳入 M1；② `WorkPermissionNotice` 严格区分活跃待审批（`online && ["running", "waiting_permission"].includes(turn.status)` 且记录 `pending` 未终态）与历史残留 `pending`（轮次已结束或离线 → 中性「历史未结算审批记录」，无琥珀色与跳转按钮）；③ 明确 Owner 跳转目标解析（优先 `request.conversation_id`，否则从 `namesQuery`/缓存匹配本人与 `agentId` 的严格 2 人、非外部影子、未解散 1:1 私聊，找不到时隐藏跳转按钮仅显示引导文案）；④ 修正停止接口为真实 `@nano/product-contracts/im-work-http` `workHttp.cancel` / `workHttp.stop`，将 `waiting_permission` 纳入可停状态，排除 `lifecycle_disabled || lifecycle_stopping || nativeMode || selectedChildSession`，并抽取共享 `useWorkStopAction`（含 6 态横幅与 `pending` 复查）。
- `R1-C2`: **accepted** — 已在 `design.md`（现状分析、架构总览、接口与数据流、M1）与 `specs/im/{agent-work,web-chat-ux}.md` 中纳入 `artifact-context.tsx` 与 `artifact-panel.tsx`，向 `SidebarAgentWorkView` → `SidebarTurnSection` → `SidebarActivityGroup` 透传当前左侧精确会话匹配态（是否为当前用户与 `source.agentId` 的 1:1 原生私聊，而非粗判 `!isGroup`）与 `canManage`，确保群聊、跨助手私聊与非 Owner 访客均有精确无误导提示。
- `R1-C3`: **accepted** — 已在 `spec.md`、`design.md`（现状分析、关键决策 #4、M1）、`specs/im/agents-nodes.md` 与 `prototype.html` 中完整升级：① 覆盖 `capabilities.ts:384-396` 全部 3 类受控工具——`fixed_capability`（「基础」）、`required_by_feature`（「特性依赖」）与工作区插件工具（`provided_by_plugin` 开启锁定 + `plugin_requires_manager` 关闭锁定，「插件」）；② 视觉全面回归 Crewden `--im-accent` 主题紫色系（普通开为实心紫、锁定开为柔和浅紫+紫边框+锁标、锁定关为柔和浅灰+锁标）；③ 所有锁定项改用 `cursor: pointer`（非 `not-allowed`）；④ 将 `agent-create-page.tsx` 与 `agent-detail-page.tsx` 纳入 M1 范围透传 Feature 依赖态。
- `R1-C4`: **accepted** — 已在 `spec.md`、`design.md`（现状分析、关键决策 #5、接口与数据流、M1）与 `specs/im/web-chat-ux.md` 中完整重构数据流：`ChatWorkspacePage` 合并 `publicAgents` + `agentsQuery` + `personalBinding` 透传 `singleThreadAgentIds` 与 `conversationAgentIds`，经补齐到 M1 的 `message-pane.tsx` → `message-pane-composer.tsx` & `thread-column.tsx` 送达 `ChatComposer`；在 `ChatComposer` 内基于实时 `rawSlashMatch` 动态计算 `allowNewCommand`（覆盖多 `@提及` `leadingAgentIds.length > 0` 与仅 `@真人` `hasLeadingMention`），并同步门控 `directControlCommand`（`prefix === "new"` 且 `allowNewCommand === false` 时保持「无匹配」空态不隐式提交）。
- `R1-W1`: **accepted** — 已在全部 3 份 delta-spec（`specs/im/{agent-work,agents-nodes,web-chat-ux}.md`）中完整保留所有仍适用的 canonical Scenarios 与规范正文；将全量工具三类锁定态归入 `设置 detail 页工具勾选态按存储真值渲染` 与 `Feature 依赖联动与轻提示` 对应条款；将 Full Work Owner 常规停止能力拆为独立的 `ADDED Requirement`（`完整 Work 页与侧栏 Work 对齐 Owner 常规停止能力`）。
- `R1-W2`: **accepted** — 已重写 `prototype.html`（紫色系、3 类锁定态含插件关锁、清除产品区内部评审说明、补齐 Sidebar 启动器候选列表、明确 Owner 底栏绿点「实时工作流」vs 非 Owner 眼睛「只读工作流」），并重新实渲染全套一致版本截图（`1171-r2-*.png`：含标注开/关、非 Owner、历史残留 `pending`、1:1 私聊 + 停止确认弹窗、2 秒浮层轻提示零挤位验证、`420px` 侧栏与 `390×844` 移动屏），同步更新 `design.md` 原型走查记录。
- `R1-W3`: **accepted** — 已在 `design.md`「本次审查安排」改为安排关键旅程短交互录屏（覆盖 2 秒浮层轻提示零挤位、`/new` 动态显隐、停止确认与状态反馈、活跃待审跨页跳转）。
- `R1-W4`: **accepted** — 已在 `spec.md`、`design.md`（关键决策 #1/#3）与 `prototype.html` 中收口：① Full Work 工具栏停止文案明确为「停止本轮」（区分顶栏「停用」），工具栏可见时去重重试折叠区 `TurnStop`；② 三处 Owner 判定统一复用 `isOwnedAgentContact`（`agent-ownership.ts`），并合并 `agentsQuery` 确保 `owner_only` 私有自有助手不被漏过滤；③ 抽取共享 `useWorkStopAction` 至 `agent-work-controls.tsx` 供双 Work 视图共用。
- `R1-R1`: **accepted** — 采纳。在 Sidebar Work 跨会话活跃待审批提示中为 Owner 增加轻量「去私聊处理 →」快捷跳转，并已在 `prototype.html` 与 delta-spec 中落实。
- `R1-R2`: **accepted** — 采纳。统一 `agents.plugins.scopeHelp` 与 `agents.capabilityFeedback.providedByPlugin` 的动词为「停用或卸载」，并在工具列表搜索框支持按来源标签与插件名过滤。
- `R1-R3`: **accepted** — 采纳。已在 `design.md` 修正 `zh.json` 行号（`1413`）与实际停止接口引用（`workHttp.cancel` / `workHttp.stop`）。


---

## Round 2

- **Reviewer**: Independent Gate 2 Design Reviewer (Antigravity, `change-design-reviewer` + `frontend-experience-review` design mode)
- **Target**: `docs/changes/feat-1171-chat-work-capability-ux/` (`spec.md`, `design.md`, `prototype.html`, `specs/im/{agent-work,agents-nodes,web-chat-ux}.md`)
- **review_mode**: `delta`
- **mode_reason**: Round 1 提出 4 CRITICAL / 4 WARNING 与 3 Recommendations 后，作者对 `spec.md`、`design.md`、`prototype.html` 与全部 3 份 delta-spec 进行了有界修订并补充全套实渲染截图；本轮复核全部 R1 问题闭环、修订引入的新边界以及变更波及范围（未变化的基础现状断言与五端矩阵结论 `retained_from: Round 1`）。
- **started_at**: `2026-12-26T12:23:12+09:00`
- **completed_at**: `2026-12-26T12:23:47+09:00`
- **duration**: `35s`

### Verdict

**Approved** — **0 CRITICAL / 0 WARNING** (plus 1 optional implementation note in Recommendations).

Round 1 全部 4 项 CRITICAL、4 项 WARNING 及 3 项 Recommendations 均已完整、实质闭环；修订后的组件数据流、权限真源复用、紫色系视觉系统、delta-spec 既有 Scenario 保留及全套原型实渲染截图均经独立核验无误，具备进入 Stage 3（M1 实施）的清晰契约。

---

### Coverage 与证据

- **架构与现状基线**（`retained_from: Round 1`，叠加核验 R2 新增接线）：
  - `ChatWorkspacePage` → `MessagePane` → `MessagePaneComposerHost` & `ThreadColumn` → `ChatComposer` → `SlashPicker` → `filterSlashCandidates` 完整链路闭环，`singleThreadAgentIds` + `conversationAgentIds` 下沉至 `ChatComposer` 动态按 `rawSlashMatch`（含多 `@提及` `leadingAgentIds` 与仅 `@真人`）计算 `allowNewCommand` 并门控 `directControlCommand`。
  - `AgentCreatePage` & `AgentDetailPage` → `PillSelector` → `AccessRow` 覆盖 `capabilities.ts:384-396` 全部 3 类锁定工具（基础、特性依赖、插件开锁与关锁）及主题紫视觉规范。
  - `AgentProfilePage` & `AgentDetailPage` → `AgentWorkPanel` 接线 `canManage`，`ArtifactContext` → `ArtifactPanel` → `SidebarAgentWorkView` 透传精确 1:1 私聊匹配态与 `canManage`，双 Work 视图统一复用 `isOwnedAgentContact`（`agent-ownership.ts`）与抽取的 `useWorkStopAction`（`agent-work-controls.tsx`，基于 `workHttp.cancel`/`workHttp.stop`）。
- **前端体验复查（`frontend-experience-review` 设计模式 — Pass）**：
  - 独立肉眼核验 8 张 R2 一致版本原型截图（位于 `scratch/proto-shots/1171-r2-*.png`）：
    - `1171-r2-owner-group.png` & `1171-r2-owner-toast.png`：全列表统一采用 Crewden 主题紫色系（`--im-accent`），普通开关（`bash`、`web_search`）、基础锁定（`send_message`）、特性依赖锁定（`task_graph`）、插件开锁（`github_create_pr`）与插件关锁（`jira_sync`）在 1 秒内清晰可辨；点击锁定开关弹出完整自动折行的 2 秒浮层轻提示且不挤动相邻行。
    - `1171-r2-owner-anno.png`：橙色虚线标注精准覆盖所有改动区域，关闭标注后产品区无任何内部评审说明文案残留。
    - `1171-r2-non-owner-admin.png`：同版本紫色系下非 Owner 团队管理员在 Full Work 与 Sidebar Work 两侧均不渲染停止按钮，Full Work 展示「等待管理者确认」，Sidebar Work 底栏呈现眼睛图标 +「只读工作流 · 仅查看」且待审提示准确写「等待管理者审批：bash（将由助手管理者在其私聊处理）」。
    - `1171-r2-historical-pending.png`：历史已结束轮次残留的 `pending` 记录呈现为中性灰「历史未结算审批记录 · 该轮已结束」，无琥珀色高亮且无误导跳转按钮。
    - `1171-r2-dm-stop-modal.png`：本助手 1:1 私聊下侧栏准确切换为「等待审批：bash（请在左侧聊天处理）」；工具栏「停止本轮」与顶栏「停用」清晰区分，二次确认弹窗明确安抚「助手保持在线状态，不会停用该助手。」。
    - `1171-r2-sidebar-420.png` & `1171-r2-mobile-390.png`：`420px` 侧栏独立宽与 `390×844` 移动窄屏均布局清晰、无溢出截断。
- **Delta-Spec 与文档完整性核验**：
  - 逐项核对 `specs/im/{agent-work,agents-nodes,web-chat-ux}.md` 与 canonical `docs/specs/im/{agent-work,agents-nodes,web-chat-ux}.md`，确认所有仍适用的既有 Scenarios 与规范正文均已完整保留，Full Work Owner 常规停止已拆为独立 `ADDED Requirement`，工具三类锁定态已准确锚定至 `设置 detail 页工具勾选态按存储真值渲染` 与 `Web 与 iOS SHALL 使用一致的 Feature 依赖联动与轻提示`。
  - 在 worktree 内实跑 `bash scripts/docs-check` 通过（`documentation integrity passed: 258 maintained Markdown sources, 77 required routes`）。

---

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核验结果与证据 | 状态 |
|---|---|---|---|
| `R1-C1` | accepted | `design.md` 现状分析/关键决策 #2/#3/M1、`spec.md` 场景 4 与 `specs/im/agent-work.md` 已完整接入 `agent-profile-page.tsx` 与 `agent-detail-page.tsx` 的 `canManage` 透传、区分活跃 `running`/`waiting_permission` 与历史残留 `pending`（`1171-r2-historical-pending.png` 验证）、闭合 Owner 1:1 私聊解析与缺省降级，并对齐真实 `workHttp.cancel`/`workHttp.stop` 及共享 6 态 `useWorkStopAction`。 | **closed** |
| `R1-C2` | accepted | `design.md`（现状分析、架构总览、接口与数据流、M1）及 `specs/im/{agent-work,web-chat-ux}.md` 已纳入 `artifact-context.tsx` 与 `artifact-panel.tsx`，向 `SidebarAgentWorkView` → `SidebarTurnSection` → `SidebarActivityGroup` 透传精确「左侧是否为当前用户与 `source.agentId` 的 1:1 原生私聊」判定与 `canManage`；群聊/非目标私聊/1:1 本助手私聊/非 Owner 四态在 `1171-r2-*.png` 实证清晰。 | **closed** |
| `R1-C3` | accepted | `spec.md`、`design.md` 关键决策 #4/M1、`specs/im/agents-nodes.md` 与 `prototype.html` 已完整覆盖 `capabilities.ts:384-396` 全部 3 类锁定工具（基础 / 特性依赖 / 插件开锁与关锁），视觉回归 Crewden `--im-accent` 紫色系、改用 `cursor: pointer`，并将 `agent-create-page.tsx` 与 `agent-detail-page.tsx` 纳入 M1 范围。 | **closed** |
| `R1-C4` | accepted | `design.md` 关键决策 #5/M1 与 `specs/im/web-chat-ux.md` 已完整接入 `message-pane.tsx` 与 `message-pane-composer.tsx`，将 `singleThreadAgentIds` 与 `conversationAgentIds` 下沉至 `ChatComposer` 结合实时 `rawSlashMatch`（覆盖多 `@提及` `leadingAgentIds` 与仅 `@真人`）动态计算 `allowNewCommand` 并门控 `directControlCommand`。 | **closed** |
| `R1-W1` | accepted | 核对全部 3 份 delta-spec 与 canonical `docs/specs/im/*.md`：仍适用的全部既有 Scenarios 与规范正文均已完整保留，Full Work 停止独立拆为 `ADDED Requirement`，工具三类锁定归属准确；`bash scripts/docs-check` 通过。 | **closed** |
| `R1-W2` | accepted | 8 张 R2 实渲染截图（`1171-r2-*.png`）同一版本紫色系一致，覆盖标注开/关、非 Owner、历史残留 `pending`、1:1 私聊 + 确认弹窗、2 秒完整折行轻提示、`420px` 侧栏与 `390×844` 移动屏；产品区已清除内部评审说明，明确 Owner 绿点「实时工作流」vs 非 Owner 眼睛「只读工作流」。 | **closed** |
| `R1-W3` | accepted | `design.md`「本次审查安排」已改为安排关键旅程短交互录屏，覆盖 2 秒浮层零挤位、`/new` 动态显隐、停止确认状态反馈与跨页跳转。 | **closed** |
| `R1-W4` | accepted | 工具栏停止定名「停止本轮」并配「不会停用该助手」确认说明（清晰区分顶栏「停用」）、可见时去重重试折叠区 `TurnStop`；三处 Owner 判定统一复用 `isOwnedAgentContact` 并合并 `agentsQuery` 保全私有自有助手；双 Work 视图共享 `useWorkStopAction`。 | **closed** |
| `R1-R1` | accepted | 已在 `spec.md`、`design.md`、`specs/im/{agent-work,web-chat-ux}.md` 与原型中为 Sidebar Work 跨会话活跃待审批的 Owner 补齐轻量「去私聊处理 →」跳转。 | **closed** |
| `R1-R2` | accepted | 已统一 `agents.plugins.scopeHelp` 与 `agents.capabilityFeedback.providedByPlugin` 动词为「停用或卸载」，并在工具搜索支持匹配来源标签与插件名。 | **closed** |
| `R1-R3` | accepted | 已在 `design.md` 修正 `zh.json` 行号（`1413`）与真实停止接口引用（`workHttp.cancel` / `workHttp.stop`）。 | **closed** |

---

### Issues

无（0 CRITICAL / 0 WARNING）。

---

### Recommendations

- **`R2-R1`（M1 实施时的历史残留 `pending` 在侧栏 Work 一致性提醒）**：Full Work 已明确将历史已结束或节点离线轮次残留的 `pending` 呈现为中性只读「历史未结算审批记录」（无跳转按钮）；M1 实施 `SidebarAgentWorkView`（`sidebar-agent-work-view.tsx:1066-1078`）时，也建议同步沿用同一活跃轮次判定条件（`online && ["running", "waiting_permission"].includes(turn.status)`），避免在侧栏回看历史轮次时仍对旧残留 `pending` 弹出琥珀色待审批提示与「去私聊处理 →」按钮。
