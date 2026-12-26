# feat-1171: 聊天斜杠指令过滤、工具与插件锁定态及 Agent Work 双视图权限交互对齐 — 技术方案

> 对齐: [spec.md](spec.md)

## Changelog

## 现状分析

### 涉及范围

- **聊天斜杠指令动态过滤（`src/IM/frontend/src/features/chat/`）**：
  - `src/IM/frontend/src/features/chat/components/slash-candidates.ts`（351 行）：`filterSlashCandidates()` 无条件把 `{ kind: "command", name: "new" }` 插入 `allCommands`，未感知目标 Agent 的 `work_mode`。新增可选参数 `allowNewCommand?: boolean`（默认 `true` 保持既有单测向后兼容）。
  - `src/IM/frontend/src/features/chat/components/slash-picker.tsx`（217 行）：透传 `allowNewCommand` 给 `filterSlashCandidates()`。
  - 完整组件数据流接线（解决 `slashMatch` 在 `ChatComposer` 内实时计算、无法仅由上层静态单布尔驱动群聊 `@Agent /` 的问题）：
    - `src/IM/frontend/src/features/chat/chat-workspace-page.tsx`：合并 `publicAgents` + `agentsQuery` + `personalBinding`（PA 必为 `global`）构造 `singleThreadAgentIds: ReadonlySet<string>` 与当前会话参与 Agent ID 列表 `conversationAgentIds`，透传至 `MessagePane`；
    - `src/IM/frontend/src/features/chat/components/message-pane.tsx`：透传 `singleThreadAgentIds` 与 `conversationAgentIds` 至 `MessagePaneComposerHost` 与 `ThreadColumn`；
    - `src/IM/frontend/src/features/chat/components/message-pane-composer.tsx` & `src/IM/frontend/src/features/chat/components/thread-column.tsx`：透传至 `ChatComposer`；
    - `src/IM/frontend/src/features/chat/components/chat-composer.tsx`（lines 297–350）：基于实时 `rawSlashMatch` 动态计算 `allowNewCommand`：
      1. 若 `rawSlashMatch.leadingAgentIds.length > 0`（覆盖单 `@Agent /` 与多 `@AgentA @AgentB /`）：当且仅当 `leadingAgentIds` 中至少有一位属于 `singleThreadAgentIds` 时为 `true`；
      2. 否则若 `rawSlashMatch.hasLeadingMention` 为真（仅 `@真人`，无前导 Agent）：`allowNewCommand = false`；
      3. 否则（裸 `/`）：当且仅当当前会话参与 Agent（`conversationAgentIds`）中至少有一位属于 `singleThreadAgentIds` 时为 `true`；
      - 同步门控 `directControlCommand`（`chat-composer.tsx:316-324`）：当 `rawSlashMatch.prefix === "new"` 且 `allowNewCommand === false` 时，不判为 `directControlCommand`，使面板保持诚实的「无匹配」空态，不悄然收起面板并放行注定失败的 `/new`。
- **能力管理页三类受控工具锁定态与插件文案统一（`src/IM/frontend/src/features/settings/agents/` & `i18n/`）**：
  - `src/IM/frontend/src/i18n/zh.json`（line 1413）与 `en.json`（line 1421）：修正 `agents.plugins.scopeHelp`，明确「如需关闭该插件提供的工具，请在此页停用或卸载插件」，不再引导回「能力管理」；同步对齐 `agents.capabilityFeedback.providedByPlugin` 的动词表述为「停用或卸载」。
  - `src/IM/frontend/src/features/settings/agents/access-list.tsx`（65 行）、`pill-selector.tsx`、`capability-editor.tsx`、`skill-source-selector.css`、`agent-create-page.tsx`、`agent-detail-page.tsx`（存量超限文件，仅作最小单行 prop 透传，净增极小）：
    - 完整覆盖 `packages/product-contracts/src/capabilities.ts:384-396` 中全部 **3 类**点击受拦截的锁定工具：
      1. 基础固定工具（`fixed_capability`）：开启锁定，标签「基础」；
      2. 工作区插件工具：`provided_by_plugin`（开启锁定，标签「插件」）以及当 `plugin_manager` 关闭时的 `plugin_requires_manager`（**关闭且锁定**，标签「插件」）；
      3. 已启用 Feature 依赖工具（`required_by_feature`）：开启锁定，标签「特性依赖」（如 `task_graph`、`plugin_manager`、`skill`、`schedule_*`、`computer_use` 等随已启用 Feature 动态联动）；
    - 视觉严格遵循 Crewden 现有主题紫色系统（`var(--im-accent)`，见 `skill-source-selector.css:38` 与 `agent-plugins-panel.tsx:89`）：普通开启为实心 `var(--im-accent)` 紫；**开启且锁定**为柔和浅紫底 + 主题紫轻边框 + 锁图标；**关闭且锁定**为柔和浅灰底 + 浅灰边框 + 锁图标；所有锁定项保持 `cursor: pointer`（绝不使用 `cursor: not-allowed`），且不设 HTML `disabled`，点击后开关不闪动并弹出既有 2 秒不挤位浮层轻提示；工具搜索同时匹配名称、来源标签与插件名。
- **Agent Work 双视图权限、共享停止状态机与审批条对齐（`src/IM/frontend/src/features/chat/` & `src/IM/frontend/src/features/settings/agents/`）**：
  - `src/IM/frontend/src/features/chat/use-chat-artifacts.ts`（129 行）：
    - 统一复用权威 Owner 判定 `isOwnedAgentContact(contact, viewer)`（`src/IM/frontend/src/features/settings/agents/agent-ownership.ts`），同时合并 `publicAgents` 与 `agentsQuery` 中的自有全局 Agent，避免漏掉 `owner_only` 私有自有助手并彻底排除 `single_thread` 与同事 PA（消除 404）；
    - `canManage` 严格由 `isOwnedAgentContact` 决定，移除错误放行的 `team_role === "owner" || team_role === "admin"`，与后端 `apps/im-server/src/work.ts:1286, 1381-1455` 完全一致。
  - `src/IM/frontend/src/features/chat/artifacts/artifact-context.tsx`、`artifact-panel.tsx`（存量超限文件，仅最小单行透传）→ `sidebar-agent-work-view.tsx`（存量超限文件，通过抽离共享停止 hook 净减行数）：
    - 由 `ArtifactWorkspaceProvider` → `ArtifactPanel` 向 `SidebarAgentWorkView` 传入当前左侧会话上下文（`activeConversationId` 及当前左侧会话是否为当前用户与目标 `source.agentId` 的 1:1 原生私聊判定函数/信息、以及用于切换会话的导航回调），并透传 `canManage` 至 `SidebarTurnSection` → `SidebarActivityGroup`；
    - 修正 `sidebar-agent-work-view.tsx:523` 的手写 Owner 比对，改为统一调用 `isOwnedAgentContact`；
    - 底部栏（line 1956–1963）：当 `showStopButton` 为真（Owner 可干预实时流）时，将原 `<Eye />` 替换为实时脉冲绿点并显示「实时工作流」（英文 `Live stream`）；非 Owner 访客保留 `<Eye />` 图标与「只读工作流」（英文 `Read-only stream`）；兼容 `isDrawer` 与 `stopped` 态文案；
    - 活跃待审批提示（line 1068–1077）：仅当左侧当前会话正是本人与 `source.agentId` 的 1:1 原生私聊时写「请在左侧聊天处理」；若是群聊或与其他助手/成员的聊天，对 Owner 提示前往与该助手的私聊处理并附轻量「去私聊处理 →」跳转（存在对应 1:1 私聊时直切），对非 Owner 访客显示「等待管理者审批：\<toolName\>（将由助手管理者在其私聊处理）」。
  - 新增共享模块 `src/IM/frontend/src/features/settings/agents/agent-work-controls.tsx`（严格控制在 800 行以内，供 Full Work 与 Sidebar Work 共同复用）：
    - `useWorkStopAction`：抽取自 `sidebar-agent-work-view.tsx` 的冻结目标快照 + `@nano/product-contracts/im-work-http` `workHttp.cancel` / `workHttp.stop` 双路派发 + 6 态横幅（`stopping / stopped / ended / stale / pending(可复查) / forbidden`）+ 二次确认弹窗状态机，让 Full Work 与 Sidebar Work 行为 100% 一致并减少 `sidebar-agent-work-view.tsx` 体积；
    - `WorkPermissionNotice`：紧凑只读审批状态条，严格区分**当前活跃待审批**（`online && ["running", "waiting_permission"].includes(turnStatus)` 且记录 `status === "pending"` 未终态）与**历史残留 `pending`**（轮次已结束或节点离线 → 中性只读「历史未结算审批记录」，无琥珀高亮、无跳转按钮）；活跃待审时对 Owner 解析目标私聊（优先 `request.conversation_id`，否则从 `namesQuery` / 会话缓存定位当前用户与 `agentId` 的严格 2 人、非外部影子、未解散 1:1 私聊；找不到时隐藏跳转按钮并展示「请前往与该助手的 1:1 私聊处理」），对非 Owner 访客显示「等待管理者确认」；
    - `WorkOwnerStopControl`：Full Work 工具栏常规停止按钮，文案明确为「停止本轮」（英文 `Stop turn`），清晰区分于页面顶栏右侧的 `AgentLifecycleAction`「停用」（`Disable`）。显示条件：`canManage && online && ["running", "waiting_permission"].includes(workStatus) && !lifecycleDisabled && !lifecycleStopping && !nativeMode && !selectedChildSession`。
  - Full Work 真实挂载入口接线：
    - `src/IM/frontend/src/features/settings/agents/agent-profile-page.tsx`（lines 118–150）：以 `isOwnedAgentContact(contact, user)` 计算 `canManage` 并传入 `<AgentWorkPanel canManage={canManage} ... />`；
    - `src/IM/frontend/src/features/settings/agents/agent-detail-page.tsx`（line 2153，Owner 专属详情页）：传入 `canManage={true}` 至 `<AgentWorkPanel />`；
    - `src/IM/frontend/src/features/settings/agents/agent-work-panel.tsx`（存量超限文件，仅最小接入保持净增 `<= 0`）：接收 `canManage?: boolean` 并透传给工具栏 `WorkOwnerStopControl` 与各 `Turn` 内的 `WorkPermissionNotice`（替换 line 855 `<PermissionCard ... disabled />`）；当工具栏 `WorkOwnerStopControl` 可见时，重试折叠区不再重复渲染冗余的 `TurnStop` 按钮，消除同页双停止入口。

### 既有约束

- 严守 800 行源码门禁（`scripts/check_source_size.py`）：
  - `agent-work-panel.tsx`（1015 行）、`sidebar-agent-work-view.tsx`（2033 行）、`agent-detail-page.tsx`（2695 行）、`artifact-panel.tsx`（1021 行）均为存量超限文件；
  - 将共享停止 hook、停止弹窗与只读审批条抽离到新文件 `agent-work-controls.tsx`，确保 `sidebar-agent-work-view.tsx` 与 `agent-work-panel.tsx` 净行数只减不增，`agent-detail-page.tsx` 与 `artifact-panel.tsx` 仅做最小单行 prop 透传（可通过抽离或精简空行保证净增量 `<= 0`）。
- 遵循用户明确产品决策：**不在聊天输入框增加额外可视化「停止」按钮**。
- 不修改后端审批/停止鉴权契约，严格对齐现有 `apps/im-server/src/work.ts`（`@nano/product-contracts/im-work-http` `workHttp.cancel` / `workHttp.stop`）与 `identity.ts:244-250`（`canViewAgentWork`）。
- 保持 `filterSlashCandidates` 默认 `allowNewCommand = true` 向后兼容，不破坏既有单测。

### 可复用能力

- `isOwnedAgentContact(contact, viewer)`（`src/IM/frontend/src/features/settings/agents/agent-ownership.ts`）：集中处理 `owner_user_id === user.id` 与遗留账号 `owner_id !== user.id` 的权威 Owner 判定，统一复用于 `use-chat-artifacts.ts`、`sidebar-agent-work-view.tsx` 与 `agent-profile-page.tsx`。
- `@nano/product-contracts/im-work-http` 的 `workHttp.cancel` / `workHttp.stop` 与 `sidebar-agent-work-view.tsx` 既有 6 态停止状态机：抽取到 `agent-work-controls.tsx` 的 `useWorkStopAction` 后供双 Work 视图共同消费。
- `packages/product-contracts/src/capabilities.ts:384-396` 的锁定原因判定模型（`fixed_capability`、`provided_by_plugin`、`plugin_requires_manager`、`required_by_feature`）：直接复用驱动 `AccessRow` 的视觉锁定态与来源标签，与点击 2 秒轻提示共享同一真源，永不漂移。

### 相关历史

- `bugfix-847`（Work 权限记录改只读回看）：此前仅将 `PermissionCard` 置为 `disabled` 导致出现灰色不可点的僵尸交互按钮；本单彻底替换为区分活跃与历史残留的清晰只读状态条 + Owner 去聊天跳转。
- `feat-430`（SlashPicker 初版）：按早期单线程模式硬编码 `/new`；本单按目标助手 `work_mode` 与实时前导 `@提及` 精准动态过滤。

## 架构总览

```mermaid
flowchart TB
  subgraph Fix1["1. 聊天斜杠 /new 动态过滤"]
    WS["ChatWorkspacePage\n合并 publicAgents + agentsQuery + personalBinding\n→ singleThreadAgentIds"] --> MP["MessagePane → ComposerHost / ThreadColumn"]
    MP --> COMP["ChatComposer\n按 rawSlashMatch(leadingAgentIds / hasLeadingMention)\n实时算 allowNewCommand + 门控 directControlCommand"]
    COMP --> SLASH["SlashPicker → filterSlashCandidates"]
  end

  subgraph Fix2["2. 能力页三类锁定态与插件文案"]
    PAGE["AgentCreatePage / AgentDetailPage\n传入 effectiveFeatures + catalog"] --> CAP["CapabilityEditor\n统一按 capabilities.ts 真源识别 3 类锁定\n(基础 / 特性依赖 / 插件开锁&关锁)"]
    CAP --> ROW["PillSelector → AccessRow\n紫色系锁定视觉 + 锁标 + cursor:pointer\n点击保持 2s 不挤位轻提示"]
    PLUG["AgentPluginsPanel\nscopeHelp 统一动词：在此页停用或卸载"]
  end

  subgraph Fix3["3. Agent Work 双视图共享权限与控制"]
    OWN["isOwnedAgentContact (agent-ownership.ts)"] --> ART["use-chat-artifacts.ts\n过滤 404 候选 & 严格 Owner canManage"]
    ART --> CTX["ArtifactContext → ArtifactPanel\n透传当前左侧 1:1 私聊匹配态 + canManage"]
    CTX --> SIDE["SidebarAgentWorkView\n• Owner: 实时点「实时工作流」+ 停止\n• 访客: 眼睛「只读工作流」\n• 跨聊待审: Owner「去私聊处理→」"]
    CTRL["agent-work-controls.tsx (新共享模块)\n• useWorkStopAction (workHttp.cancel/stop 6态)\n• WorkPermissionNotice (活跃 vs 历史残留)\n• WorkOwnerStopControl (「停止本轮」)"] --> SIDE
    CTRL --> FULL["AgentWorkPanel\n(由 AgentProfilePage & AgentDetailPage 接入 canManage)\n替换 PermissionCard disabled + 去重重试 TurnStop"]
  end
```

- **改前**：Global/PA 聊天输入 `/` 推荐必报错的 `/new`（且手打 `/new` 面板消失直接提交）；固定、Feature 依赖、插件工具与普通开关完全同外观且插件页把用户踢回能力管理；Sidebar Work 列出必 404 的单线程/他人 PA、对非 Owner 管理员显示必失败停止按钮、底部写“只读工作流”却配停止按钮且未感知当前左侧会话；Full Work 无 `canManage` 接线、渲染全灰不可点 `PermissionCard disabled`（不区分历史残留 `pending`）且缺工具栏常规停止能力。
- **改后**：`/new` 按单聊/群聊/单多 `@提及` 动态精确过滤并同步门控 `directControlCommand`；全部三类受控工具呈现统一的紫色系锁定态（含插件关闭锁定）且插件页文案自洽；双 Work 视图统一复用 `isOwnedAgentContact` 与 `useWorkStopAction`，精确感知左侧私聊上下文，Full Work 用区分活跃与历史的只读审批状态条 + 工具栏「停止本轮」彻底取代僵尸审批卡。

## 关键决策

### 1. 统一以 `isOwnedAgentContact` 为 Owner 权威真源，并合并 `publicAgents` + `agentsQuery` 过滤 Work 候选

- **结论**：`use-chat-artifacts.ts`、`sidebar-agent-work-view.tsx:523` 与 `agent-profile-page.tsx` 三处均复用 `isOwnedAgentContact(contact, viewer)`；`conversationWorkCandidates` 同时检索 `publicAgents` 与 `agentsQuery`（确保 `owner_only` 私有自有助手不被漏过滤），严格只保留 `work_mode === "global"` 且 `(role !== "personal" || isOwned)` 的助手；`canManage` 彻底移除 `team_role === "owner" || "admin"` 的错误放行。
- **理由**：后端 `apps/im-server/src/work.ts` 严格以 `work_mode === 'global'` 与 `owner_id === user.owner_id` 鉴权；复用既有 `agent-ownership.ts` 可避免遗留账号 `owner_id !== user.id` 的权限漂移。

### 2. Full Work 只读审批状态条严格区分「活跃待审批」与「历史未结算残留」，并闭环目标私聊解析

- **结论**：`WorkPermissionNotice` 判定逻辑如下：
  - **活跃待审批**：仅当 `online === true && ["running", "waiting_permission"].includes(turn.status)` 且审批记录为未结案 `pending` 时，显示琥珀色「等待审批」；
    - 对 Owner：优先跳转到 `request.conversation_id`；若载荷无 `conversation_id`（真实外部 Worker 审批路由到 Owner 1:1 私聊），从已加载 `namesQuery` / 会话缓存解析本人与 `agentId` 的严格 2 人、非外部影子、未解散 1:1 私聊并渲染「前往聊天处理 →」；若尚未定位到该私聊，则不渲染失效空按钮，改显示清晰提示「请前往与该助手的 1:1 私聊处理」；
    - 对非 Owner 访客：显示「等待管理者确认」，不提供跳转按钮。
  - **历史残留 `pending`**（对应轮次已结束、或节点已离线）：渲染中性只读状态「历史未结算审批记录」，不高亮琥珀色，不提供跳转按钮，绝不把 Owner 骗进没有审批卡的空会话。
  - **历史终态**（已允许 / 已拒绝 / 已过期）：中性只读状态条，无任何禁用输入框或假按钮。
- **理由**：真实 Work 轨迹载荷不保证携带 `conversation_id`，且历史日志可能残留旧版 `pending`；区分活跃与历史才能做到既不丢真跳转也不制造假警报。

### 3. 双 Work 视图共享 `useWorkStopAction`，Full Work 工具栏使用「停止本轮」清晰区分顶栏「停用」

- **结论**：
  - 将 `sidebar-agent-work-view.tsx` 既有停止状态机（冻结目标快照、`workHttp.cancel` / `workHttp.stop` 双路派发、6 态反馈横幅 `stopping / stopped / ended / stale / pending / forbidden`、二次确认弹窗）抽取至 `agent-work-controls.tsx` 的 `useWorkStopAction`，由 Sidebar Work 与 Full Work 共同调用。
  - Full Work 工具栏新增 `WorkOwnerStopControl`：按钮文案采用「停止本轮」（英文 `Stop turn`），与顶栏右侧 `AgentLifecycleAction`「停用」（`Disable`）在文案与位置上清晰区分；显示条件为 `canManage && online && ["running", "waiting_permission"].includes(workStatus) && !lifecycleDisabled && !lifecycleStopping && !nativeMode && !selectedChildSession`。
  - 当工具栏「停止本轮」处于可见态时，主轮次重试折叠区不再重复渲染第二个 `TurnStop` 按钮，避免同页重复停止入口。
- **理由**：助手卡在 `waiting_permission` 时恰恰最需要 Owner 停止；在原生轨迹或子执行视图隐藏主停止按钮可防止误停错误作用域；共享单一 hook 可杜绝双份实现漂移。

### 4. `AccessRow` 锁定态覆盖全部 3 类受控工具，延续 Crewden 主题紫色系与 `cursor: pointer`

- **结论**：基于 `capabilities.ts` 的统一锁定真源，在 `AccessRow` 中区分：
  - 普通开启：实心 `var(--im-accent)` 紫；普通关闭：标准中性灰；
  - 锁定开启（`fixed_capability`「基础」、`required_by_feature`「特性依赖」、`provided_by_plugin`「插件」）：柔和浅紫底 + 主题紫边框 + 锁标（一眼传达「已开启」且「受控不可直关」）；
  - 锁定关闭（`plugin_requires_manager`「插件」，即 `plugin_manager` 关闭时的工作区插件工具）：柔和浅灰底 + 浅灰边框 + 锁标（一眼传达「未激活」且「需先开启插件管理」）；
  - 所有锁定项均设 `cursor: pointer`（非 `not-allowed`）、不设 HTML `disabled`，点击后开关状态不闪动并弹出原有 2 秒不挤位浮层轻提示；工具列表搜索同时匹配名称、来源标签与插件名。
- **理由**：覆盖 `required_by_feature` 后，全列表所有会被点击拦截的工具都有锁标，心智模型 100% 自洽；沿用 `--im-accent` 紫色系使工具列表与相邻 Skill/插件列表视觉统一。

### 5. `SlashPicker` `/new` 过滤下沉至 `ChatComposer` 动态计算，覆盖多 `@提及` 与 `directControlCommand` 门控

- **结论**：由 `ChatWorkspacePage` 合并 `publicAgents` + `agentsQuery` + `personalBinding` 向下透传 `singleThreadAgentIds` 与 `conversationAgentIds`（经 `MessagePane` → `MessagePaneComposerHost` & `ThreadColumn` → `ChatComposer`）。`ChatComposer` 结合实时 `rawSlashMatch` 计算 `allowNewCommand`：
  - `leadingAgentIds.length > 0` → `leadingAgentIds.some((id) => singleThreadAgentIds.has(id))`；
  - 否则若 `hasLeadingMention`（仅 `@真人`）→ `false`；
  - 否则 → `conversationAgentIds.some((id) => singleThreadAgentIds.has(id))`；
  - 若 `rawSlashMatch.prefix === "new"` 且 `allowNewCommand === false`，`directControlCommand` 返回 `null`，面板保持「无匹配」空态而不隐式放行发送。
  - 冷启动稳定性：目录未就绪前，仅已知为 PA（`personalBinding`）直接判 `false`；待 `publicAgents`/`agentsQuery` 就绪后立即反映真实 `singleThreadAgentIds`，避免对单线程会话反复抖动。
- **理由**：解决组件树断点与混合群聊多 `@全局助手` 漏放 `/new` 的边界漏洞，同时消除手打 `/new` 面板突然消失提交报错的突兀体验。

## 接口与数据流

- **无后端 API / 协议 schema 变更**：全部复用既有 IM HTTP 接口（`@nano/product-contracts/im-work-http` 的 `workHttp.cancel` / `workHttp.stop`、`publicAgents`/`agentsQuery`/`personalBinding` `work_mode`、`capabilities.ts` 锁定真源）。
- **组件接口增量**：
  - `filterSlashCandidates({ ..., allowNewCommand = true })`；
  - `ChatComposer({ ..., singleThreadAgentIds?: ReadonlySet<string>; conversationAgentIds?: readonly string[] })`；
  - `AccessRow({ ..., locked?: boolean; lockedTag?: string })`；
  - `ArtifactWorkspaceProvider` / `ArtifactPanel` / `SidebarAgentWorkView` 新增左侧会话上下文（`activeConversationId`、是否为本人与目标 Agent 的 1:1 原生私聊、`onNavigateConversation`）与 `canManage` 透传；
  - `AgentWorkPanel({ ..., canManage?: boolean })`（由 `AgentProfilePage` 与 `AgentDetailPage` 传入）；
  - `agent-work-controls.tsx` 导出 `useWorkStopAction`、`WorkPermissionNotice` 与 `WorkOwnerStopControl`。

## 前端原型

- **要通过原型判断的设计决定**：
  1. 工具列表中普通开关（实心主题紫 / 灰）与全部三类锁定态（基础 / 特性依赖 / 插件开启锁定为柔和浅紫 + 锁标；插件关闭锁定为柔和浅灰 + 锁标）并排时，视觉层次是否统一克制、1 秒可辨，且点击任意锁定项时 2 秒浮层轻提示是否完全不挤动相邻布局；
  2. Full Work 页中的 `WorkPermissionNotice`（区分活跃待审 Owner 跳转 / 非 Owner 访客「等待管理者确认」/ 历史残留 `pending` 中性只读 / 已允许终态）与工具栏「停止本轮」（区分顶栏「停用」）的视觉权重与确认弹窗是否自然；
  3. Sidebar Work 顶部启动器候选列表（排除单线程/他人 PA）、Owner 实时流底栏（绿点「实时工作流」+「停止」）、非 Owner 访客底栏（眼睛「只读工作流」无停止）以及跨会话（群聊/其他私聊 vs 本人 1:1 私聊）待审批提示（含 Owner「去私聊处理 →」）是否清晰无矛盾。
- **原型入口**：[prototype.html](prototype.html)
- **用户目标与体验方案**：完整复用 Crewden 主题紫色系（`--im-accent: #6c47ff`）、浅暖灰画布与圆角卡片语言；产品区内不混入任何内部评审说明文字，变更高亮仅通过可开关的橙色标注展示。
- **用户需要判断的问题**：紫色系柔和锁定开关（开锁与关锁）是否一眼可辨且不刺眼；Full Work 工具栏「停止本轮」与顶栏「停用」是否清晰不混淆；活跃待审与历史残留 `pending` 的视觉区分是否明确；Sidebar Work 跨会话 Owner 快捷跳转是否顺手。
- **呈现方式与覆盖范围**：支持在顶部演示栏切换角色（Owner / 非 Owner 管理员）、左侧聊天上下文（群聊 / 其他助手私聊 / 本助手 1:1 私聊）、审批状态（活跃待审批 / 历史未结算残留 / 已允许终态）、视口（桌面 `1280` / 侧栏 `420` 独立预览 / 移动 `390`）以及「标出本次新增」开关。
- **交互边界**：点击全部 4 种锁定工具触发真实 2 秒不挤位浮层轻提示；工具搜索框真实按名称/标签/插件名过滤；Full Work「停止本轮」与 Sidebar Work「停止」共用确认弹窗并真实更新为已停止状态；Sidebar 启动器候选切换与 Owner 跨聊「去私聊处理 →」均可真实交互。

### 现有 UX grounding

| 当前产品入口 | 画面与操作基线 | 沿用或改善的体验及原因 | 本次设计 |
|---|---|---|---|
| 能力管理 → 工具列表 (`AccessRow`) | `access-list.tsx` 开关均使用 `--im-accent` 紫且锁定与普通外观完全一致；插件页把用户踢回能力管理 | 沿用 `--im-accent` 紫色系与 2 秒不挤位轻提示；为全部 3 类受控工具（含关锁插件工具）补柔和锁定态与 `cursor: pointer`，统一插件页动词 | 紫色系开锁 / 浅灰关锁 +「基础 / 特性依赖 / 插件」标签 |
| 聊天 `/` 候选 (`SlashPicker`) | `slash-candidates.ts:344` 在 Global/PA 置顶 `/new`，手打 `/new` 触发 `directControlCommand` 直接提交报错 | 保留 `/stop`、`/compact`、Skills 与键盘交互；在 `ChatComposer` 按目标与前导 `@提及` 动态过滤并门控快捷提交 | Global/PA 与 `@全局助手 /` 隐藏 `/new` 且不隐式放行 |
| Full Work (`AgentWorkPanel`) | `agent-work-panel.tsx:855` 渲染全灰 `PermissionCard disabled`（不区分历史残留），缺工具栏常规停止且未接 `canManage` | 保留工具栏结构与只读定位；接入 `canManage`，替换僵尸卡为区分活跃与历史的只读条，补工具栏「停止本轮」并去重重试 `TurnStop` | `WorkPermissionNotice` + `WorkOwnerStopControl` |
| Sidebar Work (`SidebarAgentWorkView`) | `sidebar-agent-work-view.tsx:1073,1956` 与 `use-chat-artifacts.ts:90-104`：候选含 404 项、管理员假停止、写「只读工作流」配 `<Eye />` 却带停止按钮、未感知当前左侧会话 | 复用 `isOwnedAgentContact` 与共享 `useWorkStopAction`；透传精确 1:1 私聊匹配态，Owner 用实时点+「实时工作流」，跨聊附「去私聊处理 →」 | 零 404 候选 + 严格 Owner 权限 + 精确跨聊提示 |

### 原型对齐契约

| 原型区域 / 状态 | 对齐级别 | 产品入口 | 必验 viewport / 状态 | 下游验收投影 |
|---|---|---|---|---|
| 能力页普通 vs 3 类锁定态（基础 / 特性依赖 / 插件开锁 & 关锁）与 2s 不挤位轻提示 | must-match | `AccessRow` / `CapabilityEditor` | 桌面 `1280×800` & 移动 `390×844`；紫色系配色、点击不挤动布局 | M1 `[reviewer]` S2 |
| Full Work 区分活跃/历史残留/终态只读审批条 + 工具栏「停止本轮」（区分顶栏「停用」）与确认弹窗 | must-match | `AgentWorkPanel` (`/settings/agents/:id?view=work`) | 桌面 `1280×800`；Owner 运行态 / 非 Owner 访客 / 活跃待审 / 历史残留 / 已允许 / 确认弹窗 | M1 `[reviewer]` S4 |
| Sidebar Work 启动器零 404 候选 + 底部图标文案（绿点「实时工作流」vs 眼睛「只读工作流」）+ 精确跨聊提示 | must-match | `SidebarAgentWorkView` | 侧栏 `420px` 宽 & 移动 `390×844`；Owner 与非 Owner、群聊 vs 本助手 1:1 私聊 | M1 `[reviewer]` S3 |

### 原型走查

- **实际渲染与走查范围**：已使用无头 Chromium 实渲染并肉眼核对 `prototype.html` 全部状态与视口（截图落盘于 `scratch/proto-shots/1171-r2-*.png`）：
  1. `1280×800` Owner 群聊活跃待审态（`1171-r2-owner-group.png`、点击锁定插件开关弹 2 秒轻提示 `1171-r2-owner-toast.png`、标注开启 `1171-r2-owner-anno.png`）；
  2. `1280×800` 非 Owner 管理员态（`1171-r2-non-owner-admin.png`）；
  3. `1280×800` 历史未结算残留 `pending` 态（`1171-r2-historical-pending.png`）；
  4. `1280×800` 本助手 1:1 私聊态 + 「停止本轮」二次确认弹窗（`1171-r2-dm-stop-modal.png`）；
  5. `420px` 侧栏独立宽（`1171-r2-sidebar-420.png`）与 `390×844` 移动窄屏态（`1171-r2-mobile-390.png`）。
- **体验判断与修正结论**：
  - 工具开关已全面回归 Crewden 主题紫色系（`--im-accent: #6c47ff`），普通开启（实心紫）、三类锁定开启（「基础」「特性依赖」「插件」，柔和浅紫 + 紫边框 + 锁标）与插件关闭锁定（`jira_sync` 柔和灰 + 锁标）在桌面与 `390px` 移动屏下均 1 秒可辨；点击锁定开关实测相邻行坐标 `before_y = after_y = 559.5`（0px 布局挤动），首轮截图发现单行截断 `...` 后已立刻改为自动折行完整展示提示全文；
  - Full Work 工具栏「停止本轮」与顶栏「停用」清晰区分，二次确认弹窗说明“不会停用该助手”；活跃待审（琥珀 + Owner「前往聊天处理 →」/ 访客「等待管理者确认」）与历史未结算残留（中性灰「历史未结算审批记录」，无跳转按钮）视觉界限分明；
  - Sidebar Work 顶栏展示真实零 404 候选启动器，Owner 底栏以绿色实时点 +「实时工作流」配「停止」，非 Owner 保留眼睛图标 +「只读工作流」；跨会话待审批对 Owner 提供「去私聊处理 →」，在 1:1 私聊准确切为「请在左侧聊天处理」；产品区已彻底清除内部评审说明文字。
- **未验证项**：无（真实聊天 SlashPicker 键盘/多提及交互与隔离 IM 实时流留在 M1 实施与 Stage 4 验收）。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 实施 SlashPicker `/new` 动态过滤与 `directControlCommand` 门控、能力页三类受控工具紫色系锁定态与插件文案统一、Sidebar Work 候选/权限/跨聊提示修复、Full Work 区分活跃与历史的只读审批条与工具栏「停止本轮」；Vitest + 真实浏览器走查与关键交互录屏验证。 |
| `Desktop (macOS)` | `shared` | 桌面主窗口共享 `src/IM/frontend`，直接继承上述全部 Web 改动（含右侧栏工作台启动器候选零 404 与停止权限修复），无原生宿主改动。 |
| `Desktop (Windows)` | `shared` | 同 `Desktop (macOS)`，共享前端实现。 |
| `iOS` | `platform-exempt` | 本单修复的 4 项均属于 Web/Desktop 前端特有实现（Web `SlashPicker`、Web `AccessRow` 插件/工具页文案、Web `SidebarAgentWorkView`、Web `AgentWorkPanel` 僵尸 `PermissionCard disabled`）；iOS 原生客户端本身无 `SidebarAgentWorkView`、无 `PermissionCard disabled`、且已有原生停止入口（`docs/specs/im/ios-client.md`），不涉及共享契约变更。 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 不改动节点运行时、RPC 或审批后端，严格复用现有 IM 鉴权与 `workHttp.cancel` / `workHttp.stop` 接口。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1（代码正确性 + 权限对齐 + 契约） | `work_mode` 与多 `@提及` 动态过滤 `/new` 及 `directControlCommand` 门控、`isOwnedAgentContact` 统一权限边界与 `work.ts` 一致、三类工具锁定态与 `capabilities.ts` 真源对齐、Full Work 活跃 vs 历史 `pending` 区分与共享 `useWorkStopAction`、800 行源码门禁与 delta-spec 一致性 | `change-code-review`（Stage 4） | 完整 diff、Vitest（`slash-candidates`、`slash-picker`、`chat-composer`、`access-list`、`capability-editor`、`agent-work-panel`、`agent-work-controls`、`sidebar-agent-work`、`use-chat-artifacts`）、`docs-check`、`check_source_size.py`、`check_platform_parity.py` |
| 编组 2（前端体验 + 产品设计 + 真实界面验证） | 紫色系三类锁定工具辨识度与 2 秒轻提示零挤位、插件页文案自洽性、Full Work 工具栏「停止本轮」与顶栏「停用」操作权重区分、审批状态条层级、Sidebar Work 底部图标/文案与精确跨聊提示及跳转体验 | `frontend-experience-review` + `product-journey-review`（设计期 Gate 2 审原型与方案；Stage 4 审真实浏览器现场） | Gate 2 实渲染全套 `prototype.html` 截图审查；Stage 4 在隔离 IM + 前端真实浏览器验证 4 大场景并留存截图与短交互录屏证据 |

**关键旅程录屏**: 需要录制（遵循 `docs/development/journey-recording.md` 与 `frontend-experience-cases.md` 动态交互验证要求）。
- **必录旅程与场景**（桌面 `1280×800` 及含 `420px` 侧栏场景，短分段即可）：
  1. 能力管理页展开全量工具列表 → 点击基础/Feature 依赖/插件锁定开关展示 2 秒轻提示不挤动列表并淡出 → 切到「插件」页核对一致说明；
  2. 聊天页在 Global/PA 会话与混合群聊输入 `/`、`/new` 与 `@单线程助手 /` 演示 `/new` 实时动态显隐；
  3. 侧栏 Work（Owner 态与非 Owner 管理员态切换）与 Full Work 页演示「停止本轮」弹出二次确认并更新状态反馈、以及活跃待审「前往聊天处理 →」跨页跳转。
- **是否前后对照**：无需录改前对照，改后完整交互录屏配合静态对照截图即可充分证明动态稳定性。

## 契约层增量 (delta-spec)

- `im/web-chat-ux`: [specs/im/web-chat-ux.md](specs/im/web-chat-ux.md) — 保留所有仍适用既有 Scenario，修订 Slash 候选与 `directControlCommand` 按目标助手 `work_mode` 及前导 `@提及` 动态过滤 `/new`；修订右侧工作台 Agent Work 候选权限过滤、Owner 停止权限、底部状态图标/文案与跨会话待审批提示。
- `im/agent-work`: [specs/im/agent-work.md](specs/im/agent-work.md) — 保留所有仍适用既有 Scenario，修订完整 Work 页权限记录区分活跃待审批（Owner 跳聊 / 访客只读）与历史未结算残留（中性无跳转），并新增独立 Requirement 规范完整 Work 页与侧栏 Work 对齐 Owner 常规「停止本轮」能力。
- `im/agents-nodes`: [specs/im/agents-nodes.md](specs/im/agents-nodes.md) — 保留所有仍适用既有 Scenario，修订「设置 detail 页工具勾选态按存储真值渲染」与「Feature 依赖联动与轻提示」补充全部三类受控工具（基础 / Feature 依赖 / 插件开锁与关锁）的紫色系锁定视觉辨识态，修订「workspace 自动工具」补充插件页统一动词自洽说明。

## 风险与回退

- **现有前端测试断言旧文案或旧行为**：如 `slash-candidates.test.ts` 未传 `allowNewCommand` 时因默认 `true` 不受破坏；`chat-composer.test.tsx`、`sidebar-agent-work.test.tsx`、`agent-work-panel.test.tsx`、`agent-detail-page.test.tsx` 中断言「只读工作流」或 `PermissionCard` 的旧用例同步更新为新契约断言。
- **存量超限文件控制**：`agent-work-panel.tsx`、`sidebar-agent-work-view.tsx`、`agent-detail-page.tsx`、`artifact-panel.tsx` 通过抽离 `agent-work-controls.tsx` 与最小接线确保全部满足 `scripts/check_source_size.py`。
- **回退**：纯前端改动，零数据库或后端协议变更，可整单安全回退。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 IM Server + Web 前端（预览/验证） | 结束对应终端进程（或 `./scripts/e2e-down.sh`） | `pnpm --filter @nano/im-server build && pnpm --filter @nano/im-frontend test` / 启动隔离 IM + Vite dev server | `curl -fsS http://127.0.0.1:<port>/health` |

**Review 驱动方式**:
1. 前端单测与构建：`pnpm --filter @nano/im-frontend test` 与 `pnpm --filter @nano/im-frontend build`；
2. 真实浏览器走查与录屏：在隔离 IM 中覆盖 ① Global/PA、单线程与混合群聊单/多 `@提及` 输入 `/` 与 `/new`；② 助手创建与编辑页展开全量工具核对三类锁定态（含插件关锁）+ 2 秒轻提示零挤位与插件页文案；③ 聊天侧栏 Work 核对候选列表、Owner 与非 Owner 管理员停止权限、底部绿点/眼睛文案及群聊 vs 1:1 私聊待审提示；④ Full Work 页核对区分活跃与历史的只读审批条、Owner 跳转及工具栏「停止本轮」确认与反馈。

**验收前置**: 无外部账号或收费凭据依赖；仅需本机 Node/pnpm 与 Chromium。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 斜杠 `/new` 动态过滤、三类工具锁定态与 Agent Work 双视图对齐 | — | A | `src/IM/frontend/src/features/chat/{components/slash-candidates.ts,components/slash-picker.tsx,components/chat-composer.tsx,components/message-pane.tsx,components/message-pane-composer.tsx,components/thread-column.tsx,chat-workspace-page.tsx,use-chat-artifacts.ts,artifacts/artifact-context.tsx,artifacts/artifact-panel.tsx,artifacts/sidebar-agent-work-view.tsx}`、`src/IM/frontend/src/features/settings/agents/{access-list.tsx,pill-selector.tsx,capability-editor.tsx,skill-source-selector.css,agent-create-page.tsx,agent-detail-page.tsx,agent-profile-page.tsx,agent-work-controls.tsx,agent-work-panel.tsx}`、`src/IM/frontend/src/i18n/{zh,en}.json` | `[reviewer]` S1 Global/PA 与 `@全局助手 /`（含多提及与手打 `/new`）不推荐也不隐式放行 `/new`，单线程与含单线程的 `@提及 /` 正常显示 `/new`；S2 创建与编辑页三类受控工具（基础 / Feature 依赖 / 插件开锁与关锁）呈现紫色系清晰锁定态、`cursor: pointer`、点击保留 2 秒不挤位轻提示且支持按来源标签/插件名搜索，插件页说明统一为「停用或卸载」；S3 侧栏 Work 候选无 404 且保留私有自有助手、非 Owner 管理员无假停止按钮（眼睛「只读工作流」）、Owner 底部绿点「实时工作流」、跨聊待审精确感知当前 1:1 私聊并为 Owner 提供「去私聊处理 →」；S4 Full Work 页区分活跃待审与历史残留 `pending`（取代灰色僵尸审批卡），工具栏提供「停止本轮」（区分顶栏「停用」、去重重试区 `TurnStop`）并与侧栏共享 6 态停止反馈。<br>`[worker]` 相关 Vitest 用例全绿且新增边界测试覆盖上述全部场景；`pnpm --filter @nano/im-frontend build`、`scripts/docs-check`、`scripts/check_source_size.py`、`scripts/check_platform_parity.py` 通过；真实浏览器走查截图与短交互录屏证据落盘。 |
