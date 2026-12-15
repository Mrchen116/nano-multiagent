# feat-978 · 智能体停用刹车重设计 — 技术方案

## Changelog

- 2026-12-15（用户验收截图迭代）：按用户反馈去掉第一行三按钮并排，恢复第一行原版干净的「设置 + 发消息」，改为在页头第二行 `AgentNavigation` 导航 Tab 最右侧放置无边框极简文字「⏻ 停用 / ▷ 启用」（悬停微红，点击仍弹出锚定 Popover 轻量确认；375px 窄屏同排单行对齐）。
- 2026-12-14（Round 2 修订）：回应 Gate 2 Round 1 全部 2 CRITICAL / 4 WARNING 与优化建议：
  - 明确 iOS `AgentWorkView` 顶栏刹车仅受 `sessionID == nil && canManage` 控制（跨全部 3 个 Tab、独立于 `root` 加载态）、`root == nil` 不误报离线，且 `.confirmationDialog` 挂载在外层视图；
  - 明确 iOS 共享 `@Observable AgentLifecycleStore` 提升至 `AgentProfileView`、`AgentWorkView` 与 `AgentConfigView`，头部「已停用」胶囊以共享状态为权威源、操作行下方不重复渲染胶囊，并引入进程内 `crewdenAgentLifecycleChanged` 通知 + `onAppear` 即时刷新实现三页零延迟同步；
  - 明确 iOS 确认弹框标题带出目标智能体名称、`AgentProfileView` 身份次行支持自然换行防挤压、`AgentConfigView.swift` 同步接入生命周期通知以自然满足 `settings/iOS` 五端旅程门禁；
  - 补齐 Web `agent-details.css` 旧高优先级覆盖规则替换与窄屏断点清理、Popover `role="dialog"` / `tabIndex={-1}` / `z-index: 90` / 显式回焦 / 点击确认即收起契约、`AgentProfilePage` 删除态保护、强制传入已保存名称、空 `.agent-management` 消除与共享 `isOwnedAgentContact` helper。
- 2026-12-14：初版设计定稿。

## 现状分析

基线为 `origin/develop`（`8afca2a02`）：

1. **Web / 桌面端**：
   - `AgentDetailPage`（[agent-detail-page.tsx](../../../../src/IM/frontend/src/features/settings/agents/agent-detail-page.tsx)）与 `AgentProfilePage`（[agent-profile-page.tsx](../../../../src/IM/frontend/src/features/settings/agents/agent-profile-page.tsx)）共享 `AgentIdentity` 顶栏组件（[agent-detail-navigation.tsx](../../../../src/IM/frontend/src/features/settings/agents/agent-detail-navigation.tsx)）。
   - `feat-942` 改版后，顶栏右侧 `.agent-actions` 仅保留 `AgentSettingsButton`（⚙️）和「发消息」按钮；`AgentProfilePage`（`?view=work`）移除了 `AgentLifecycleAction` 且未传入 `badge`；`AgentDetailPage` 将 `AgentLifecycleAction` 放在 `activeSection === "config"` 最底部的 `.agent-management` 中（5 张配置卡片下方），`SettingsIndex` 也无锚点。
   - 样式冲突历史遗留：[agent-details.css](../../../../src/IM/frontend/src/features/settings/agents/agent-details.css) L27-31 存在高优先级旧覆盖 `.agent-home .agent-actions .im-agent-lifecycle-action { color: var(--im-text-muted); background: transparent; border: 0; padding: 6px; }`，且 L159（`max-width: 48%`）、L218（`max-width: none`）、L219（32px 齿轮）与 `agent-settings.css:106`（`<=767px` 时 `min-height: 40px`）存在断点冲突，`.agent-identity` 缺少窄屏换行。
   - 权限判断缺陷：`agent-detail-page.tsx` 使用 `const self = useAuthStore(s => s.user?.id)` 与 `draft.owner_id` 对比，而服务端 [agent-lifecycle.ts](../../../../apps/im-server/src/agent-lifecycle.ts)、[agent-deletion.ts](../../../../apps/im-server/src/agent-deletion.ts) 及 iOS [AgentConfigView.swift](../../../../src/IM/ios/NanoIM/Features/Agents/AgentConfigView.swift) 均以 `user.owner_id === profile.owner_id` 判定。当账号 `user.id !== user.owner_id` 时，Web 端合法主人看不到启停与删除按钮。
   - [agent-lifecycle.tsx](../../../../src/IM/frontend/src/features/settings/agents/agent-lifecycle.tsx) 的 `AgentLifecycleAction` 当前点击「停用 Agent」直接 `mutation.mutate('disable')`，无轻量确认层。
2. **iOS 端**：
   - 概览页 `AgentProfileView`（[AgentsView.swift](../../../../src/IM/ios/NanoIM/Features/Agents/AgentsView.swift)）将 `AgentLifecycleControls(..., groupDisableAction: true)` 放在最底部（工作、计划、管理项、助手资料之后），被折叠进 `··· 管理助手` 菜单；`header` 中 `if shownContact.lifecycle_disabled == true { ... } else if let status = shownContact.status` 互斥显示，既隐藏了节点在线状态，又与 `/lifecycle` 存在 0–3 秒轮询割裂。
   - 工作页 `AgentWorkView`（[AgentWorkView.swift](../../../../src/IM/ios/NanoIM/Features/Agents/AgentWorkView.swift)）把 `AgentLifecycleControls` 放在右上角 `...`（且受 `if let root, tab == .records` 门禁）推入的二级页面「更多工作信息」的 `workDetails` 中，叠加 `groupDisableAction: true` 菜单，停用需 4 次点击 + 页面跳转。
   - 配置页 `AgentConfigView`（[AgentConfigView.swift](../../../../src/IM/ios/NanoIM/Features/Agents/AgentConfigView.swift)）顶部卡片底部为 `Toggle("启用 Agent")` + `.confirmationDialog`，但与概览/工作页尚未通过进程内状态通知做到返回即同步。
3. **随包说明**：
   - [web-im-and-agents.md](../../../../packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md) 第 71 行仍写「均在配置页受控执行」，需同步为「启停在智能体页顶部操作，永久删除在设置页受控执行」。

## 架构总览

本次不新增或修改任何服务端 HTTP/WS 接口、共享 schema 或节点运行时逻辑，完全复用既有 `/im/v1/agents/:agent_id/lifecycle`（`GET` / `PUT`）与 `/lifecycle/retry`（`POST`）及 `agent.lifecycle.changed` 实时事件：

- **Web / 桌面端**（共享 `src/IM/frontend/src`）：
  - 升级 `AgentLifecycleAction`（[agent-lifecycle.tsx](../../../../src/IM/frontend/src/features/settings/agents/agent-lifecycle.tsx)）：增加图标与清晰刹车层级样式，为 `disable` 动作内置锚定轻量确认 Popover（复用现有 [bind-anchored-popover.ts](../../../../src/IM/frontend/src/features/chat/components/bind-anchored-popover.ts) + `createPortal`），`enable` 与 `retry` 保持一键直发。
  - 将 `AgentLifecycleAction` 放回 `AgentDetailPage` 与 `AgentProfilePage` 的 `AgentIdentity` 顶栏 `.agent-actions`（置于 `⚙️` 左侧，与「发消息」拉开主次层级）；从 `AgentDetailPage` 的 `config` 底部移除重复停用按钮，且 `.agent-management` 容器仅在 `currentDeletion && !personal && canManageOwner` 成立时渲染（不留空白容器）。
  - 抽离共享 `isOwnedAgentContact(agent, user)` 与 `ownerIdForUser(user)` helper，统一修复 `AgentDetailPage`、`AgentProfilePage` 及相关目录组件中的拥有者判断（对齐 `user.owner_id`）；补齐 `AgentProfilePage`（`?view=work`）的 `!deletionState` 保护、`AgentDeletionStatus`、紧凑 `已停用` 徽标与 `showLifecycleNotice` 过滤。
  - 清理 [agent-details.css](../../../../src/IM/frontend/src/features/settings/agents/agent-details.css) 中冲突的旧规则和窄屏断点，统一宽窄屏顶栏高度、换行与 Popover 样式。
- **iOS 端**（原生 SwiftUI `src/IM/ios/NanoIM/Features/Agents/`）：
  - 在 [AgentLifecycleView.swift](../../../../src/IM/ios/NanoIM/Features/Agents/AgentLifecycleView.swift) 引入共享的 `@Observable @MainActor final class AgentLifecycleStore` 与进程内通知 `Notification.Name.crewdenAgentLifecycleChanged`（携带 `agentID` 与 `AgentLifecycleSnapshot`），并在任意页写操作成功时即时广播；同时移除 `groupDisableAction`（废弃 `··· 管理助手` 二级折叠菜单）。
  - `AgentProfileView`（概览页）：移除底部控件，在 `owned == true` 时挂载单一 `AgentLifecycleStore`；首屏 `header` 操作行并排展示「发消息」与刹车按钮，操作行下方仅展示停用中/离线/失败/错误与已停用恢复提示（**不重复输出**「已停用」胶囊）；`header` 名称下方以 `owned ? (lifecycle.state?.canEnable ?? (shownContact.lifecycle_disabled == true)) : (shownContact.lifecycle_disabled == true)` 作为单一权威源独立并列展示「已停用」胶囊与节点在线/离线状态（非主人访客不额外轮询 `/lifecycle`）。
  - `AgentWorkView`（工作页）：移除二级页 `workDetails` 中的停用入口；对根视图（`sessionID == nil && canManage`）挂载单一 `AgentLifecycleStore`，在导航栏 `.topBarTrailing` **跨全部三个 Tab（工作记录 / 派工关系 / 关联执行）且独立于 `root` 加载态**常驻紧凑刹车按钮（位于 `...` 左侧，现有 `...` 继续单独受 `if let root, tab == .records` 门禁）；Tab 栏下方按需展示紧凑状态/重试条（正常启用态零占位）。
  - `AgentConfigView`（配置页）：顶部身份卡底部的 `Toggle("启用 Agent")` + 永久删除控件接入同一 `AgentLifecycleStore` / `crewdenAgentLifecycleChanged` 广播及带智能体名称的原生确认标题，确保三页（概览 / 工作 / 配置）状态切换零延迟同步并自然覆盖 `settings/iOS` 旅程。

## 关键决策

### 1. Web 锚定确认 Popover 的交互、焦点、层叠与表单安全契约
- **定位与层叠**：复用 `bindAnchoredPopover(panel, trigger, dismiss, undefined, undefined, "below")`，通过 `createPortal(..., document.body)` 脱离文档流渲染，不挤动顶栏或页面高度；Popover 容器固定样式 `position: fixed; z-index: 90;`（高于顶栏 `.im-agent-panel-header` 的 `7`，低于 `.chat-modal-backdrop` / `.chat-modal-bottom-sheet` 模态层的 `100`），宽度 `width: min(300px, calc(100vw - 24px))`。
- **无障碍与焦点回退**：Popover 容器设置 `role="dialog"`、`aria-modal="false"`、`aria-labelledby`、`tabIndex={-1}`（供 `bindAnchoredPopover` 打开时聚焦）。因为 `bindAnchoredPopover` 不会在关闭时自动回焦，调用方在 `dismiss` 回调（`event.type === "keydown"` 即 Escape）与「取消」按钮点击时显式调用 `triggerRef.current?.focus({ preventScroll: true })`；点外部空白关闭时不强抢新点击元素的焦点。
- **触发器与表单安全**：触发按钮、取消按钮、确认停用按钮全部显式声明 `type="button"`，绝不触发外层 `<form>` 提交或影响未保存草稿；点击「确认停用」后**立即收起 Popover**（`setConfirmOpen(false)`）并在 `!lifecycle.mutation.isPending` 守卫下调用 `lifecycle.mutation.mutate("disable")`，杜绝飞行期间二次点击。
- **状态自动收敛**：当 `agentId` 切换、`canManage` 变为 `false` 或外部推送/轮询导致 `action !== "disable"` 时，自动重置 `confirmOpen = false`。

### 2. Web 顶栏视觉权重、文案与旧 CSS 清理
- **顶栏右侧顺序**：`[停用 / 启用 / 重试停用]` `[⚙️]` `[💬 发消息]`。
- **视觉语义**：
  - **运行态（`disable`）**：柔和警戒语义——36px 等高、圆角 12px、浅玫瑰描边 `#ecc8c4`、深红文字 `#a43434`、默认极浅暖底 `#fff9f8`、hover `#fff0ee`，图标 `Power`（15px）+ 简洁可见文案「停用」/「Disable」。一眼可辨是红色系紧急刹车，但以轻描边克制权重，不压过实心紫色「发消息」。
  - **已停用态（`enable`）**：原位切换为恢复态——`var(--im-accent-soft)` 底色、`var(--im-accent)` 文字与淡紫描边，图标 `Play`（15px）+「启用」/「Enable」，点击**一键直开**（无确认层）。
  - **清理失败态（`retry`）**：显眼警戒 `.danger` 样式（`#fff3f2` 底、`#e9c1bd` 框、`#a43434` 字），文案「重试停用」/「Retry disabling」，点击**直接重试**。
  - **无障碍命名与已保存名称**：`AgentDetailPage` 必须传已保存名 `detailQuery.data!.config.display_name || agentId`（与 `AgentIdentity` / `AgentDeletionControls` 一致，**严禁传 `draft.display_name`** 防止编辑或清空名称草稿时标题闪烁为空）；`AgentProfilePage` 传 `agent.display_name || agentId`。按钮 `aria-label` 保持完整语义（`停用 Agent <name>` / `Disable Agent <name>`，无 `name` 时为 `停用 Agent` / `Disable Agent`），Popover 标题显示 `停用 <name>？` / `Disable <name>?`。
- **清理冲突旧样式**：
  - **移除并替换** `agent-details.css:27-31` 中优先级 `(0,3,0)` 的旧灰字无边框规则 `.agent-home .agent-actions .im-agent-lifecycle-action`，改由新刹车状态类（`.is-disable` / `.is-enable` / `.danger`）显式掌控顶栏样式。
  - **统一窄屏断点**：清理 `agent-details.css:159`（`max-width: 48%`）与 `L218`（`max-width: none`）冲突；在 `@container (max-width: 450px)` 为 `.agent-identity` 增加 `flex-wrap: wrap`，使 `.agent-actions` 自然换至身份下方右对齐（`flex-basis: 100%; justify-content: flex-end; max-width: none;`）；统一移动端 `.agent-actions` 内刹车按钮、⚙️ 齿轮按钮（`36px×36px`）与「发消息」等高对齐，覆写 `agent-settings.css:106` 的 40px 不一致问题。

### 3. Web 权限判定对齐与 `?view=work` 删除态保护
- 抽离共享 helper（如 `agent-lifecycle.tsx` 或 `public-agents.ts` 导出）：
  - `ownerIdForUser(user)`: 返回 `user?.owner_id ?? user?.id`。
  - `isOwnedAgentContact(agent, user)`: 同时匹配 `agent.owner_user_id === user.id` 或 `agent.owner_id === ownerIdForUser(user)`。
- `agent-detail-page.tsx` 所有与 `draft.owner_id` / `detailQuery.data?.config.owner_id` 的对比（顶栏 `AgentLifecycleAction`、`useAgentDeletion`、`AgentDeletionControls`、`AgentDeletionStatus`、`canManageRole`）统一改为 `canManageOwner = Boolean(selfOwner && targetOwnerId === selfOwner)`；联系人/目录缓存 key 仍保持 `user?.id`。
- `agent-profile-page.tsx`（`?view=work`）：
  - 顶栏 `AgentIdentity` 补充 `badge={<AgentLifecycleStatus lifecycle={lifecycle} online={agent.status === "online"} compact />}`；
  - 顶栏 `.agent-actions` 在 `isOwner` 时渲染 `<AgentLifecycleAction lifecycle={lifecycle} canManage={isOwner && !deletionState} online={agent.status === "online"} name={agent.display_name || agentId} />`（带 `!deletionState` 保护，防止删除进行中误露「启用」触发服务端 `409 agent_deletion_requested`）；
  - 顶栏下方仅在 `showLifecycleNotice`（错误、停用中/离线/清理失败）时渲染 `AgentLifecycleStatus`（避免已确认停用时与 `compact` 徽标重复），并在 `isOwner && deletionState` 时渲染 `AgentDeletionStatus`。
- `agent-detail-page.tsx` 设置页底部：移走 `{management}` 后，仅在 `currentDeletion && !personal && canManageOwner` 时渲染 `<div className="agent-management"><AgentDeletionControls ... /></div>`，不留空容器。

### 4. iOS 共享生命周期状态、顶栏门禁与三页即时同步
- **共享 `@Observable AgentLifecycleStore`**：
  - 封装 `state: AgentLifecycleSnapshot?`、`busy: Bool`、`error: String?`、`actionError: String?`、`readFailed: Bool`、`confirmDisable: Bool` 及 `refresh()` / `change(_ action:)` / `requestDisable()`。
  - 任何写操作成功拿到最新 `AgentLifecycleSnapshot` 后，立即更新本实例 `state` 并通过 `NotificationCenter.default.post(name: .crewdenAgentLifecycleChanged, ...)` 广播给同一 `agentID` 的其他已挂载页面（概览 / 工作 / 配置），同时在 `onAppear` 时触发即时 `refresh()`，实现栈内返回切换零延迟同步。
  - 当外部同步或轮询导致 `action != .disable` 时，自动收敛 `confirmDisable = false`。
  - `.confirmationDialog` 统一挂载在页面外层容器（`AgentProfileView`、`AgentWorkView`、`AgentConfigView`），**不挂在 `ToolbarItem` 内**，标题带出智能体名称：`停用 \(displayName)？` / `Disable \(displayName)?`。
- **`AgentProfileView`（概览页）**：
  - 仅在 `owned == true` 时挂载 `AgentLifecycleStore` 与轮询任务（非主人访客继续仅消费 `shownContact.lifecycle_disabled`，零额外请求）。
  - `header` 名称下方：将「已停用」胶囊与 `● 在线/离线` 改为**独立并存**（不再 `else if` 吃掉在线状态），且 `owned` 时以 `lifecycle.state?.canEnable ?? (shownContact.lifecycle_disabled == true)` 作为胶囊权威源，同帧联动；使用支持换行的紧凑排布（如把管理人链接放在独立副行或自适应 `ViewThatFits` / 换行布局），防止「已停用 + 在线 + 管理人」挤压截断。
  - `header` 操作行：`HStack(spacing: 10)` 并排 `[发消息（主按钮）]` + `[停用 / 启用 / 重试停用（紧凑刹车按钮）]`；操作行下方紧贴展示 `AgentLifecycleFeedback`（**不再重复输出**「已停用」胶囊，仅展示停用中/离线/失败/刷新错误与已停用提示文案）。
  - 移除概览页底部的 `AgentLifecycleControls(..., groupDisableAction: true)`。
- **`AgentWorkView`（工作页）**：
  - 移除 `workDetails` 二级页内的 `AgentLifecycleControls`。
  - 导航栏 `.toolbar`：
    - 刹车按钮独立挂在 `ToolbarItem(placement: .topBarTrailing)`，**仅受 `sessionID == nil && canManage` 门禁**（跨 `records` / `delegation` / `sessions` 三个 Tab 且在 `root == nil` 加载中/失败时仍常驻吸顶），使用紧凑带图标文字（如 `停用` / `启用` / `重试` + `power` / `play.fill`），完整保留 `accessibilityLabel("停用 Agent \(name)")`；
    - 既有 `...`（「更多工作信息」）作为独立 `ToolbarItem(placement: .topBarTrailing)` 保留在刹车按钮右侧，继续仅受 `if let root, tab == .records` 控制。
  - `online` 判定：`root == nil`（加载中或 `/work` 读取失败）时不得误判为已确认离线，传入 `online: root.map { $0.node_connection_state == "online" } ?? true`（仅当 `root` 明确回报非 `online` 时才提示「节点离线，联网后会继续停用」）。
  - Tab 栏下方：当 `sessionID == nil && canManage` 且处于停用中/离线/失败/已停用/报错时显示紧凑状态横幅（含重试/刷新按钮），正常启用态零占位。
- **`AgentConfigView`（配置页）**：
  - 顶部身份卡底部的 `Toggle("启用 Agent")` + 永久删除控件复用同一 `AgentLifecycleStore`、带名称确认标题与 `crewdenAgentLifecycleChanged` 广播，保持单一开关不重复。

## 前端原型与状态对照

### Web / 桌面端顶栏布局示意

```text
正常启用态（概览 / 工作 / 能力 / 自动化 / 设置 全部子页一致）：
┌─────────────────────────────────────────────────────────────────────────┐
│ [头像] Personal Agent                 [⏻ 停用]  [⚙️]  [💬 发消息]        │
│        mac-mini · 在线                                                  │
│ [概览] [工作] [能力] [自动化]                                            │
└─────────────────────────────────────────────────────────────────────────┘

点击 [⏻ 停用] 弹出锚定轻量确认 Popover（z-index: 90，不遮挡主内容、不挤动布局）：
                                      ┌───────────────────────────────┐
                                      │ 停用 Personal Agent？          │
                                      │ 停用后将立即停止处理新消息与任  │
                                      │ 务，不影响未保存草稿，随时可重  │
                                      │ 新启用。                       │
                                      │            [取消]  [确认停用]  │
                                      └───────────────────────────────┘

停用中 / 离线 / 失败态：
┌─────────────────────────────────────────────────────────────────────────┐
│ [头像] Personal Agent             [正在停用…] / [重试停用] [⚙️] [💬 发消息]│
│        mac-mini · 离线                                                  │
│        节点离线，联网后会继续停用。（或：停用还没完成。）                 │
└─────────────────────────────────────────────────────────────────────────┘

已确认停用态（设备在线状态独立保留）：
┌─────────────────────────────────────────────────────────────────────────┐
│ [头像] Personal Agent [已停用]        [▶ 启用]  [⚙️]  [💬 发消息]        │
│        mac-mini · 在线                                                  │
│ [概览] [工作] [能力] [自动化]                                            │
└─────────────────────────────────────────────────────────────────────────┘
```

### iOS 布局示意

```text
概览页（AgentProfileView 首屏）：
┌───────────────────────────────────────────┐
│ < 智能体            概览              [⚙️] │
├───────────────────────────────────────────┤
│ [头像] Personal Agent                     │
│        [已停用] · ● 在线                  │  ← 已停用与在线状态独立并存
│        管理人：Test User                  │  ← 次行独立防挤压
│                                           │
│ [    💬 发消息    ]  [ ⏻ 停用 / ▶ 启用 ]   │  ← 首屏直达，无需滚动/展开菜单
│ (停用中 / 离线 / 失败 / 已停用文案提示)    │  ← 不重复渲染「已停用」胶囊
├───────────────────────────────────────────┤
│ 工作 / 当前计划 / 能力 / 自动化 / 助手资料  │
└───────────────────────────────────────────┘

工作页（AgentWorkView，跨全部 3 个 Tab 常驻）：
┌───────────────────────────────────────────┐
│ < 概览     Personal Agent  [⏻ 停用] [...] │  ← 导航栏常驻吸顶，滚动日志随时可踩
├───────────────────────────────────────────┤
│ 工作记录   派工关系   关联执行              │
├───────────────────────────────────────────┤
│ (仅已停用/停用中/离线/失败时显示紧凑状态条) │
│ [工作轨迹列表...]                          │
└───────────────────────────────────────────┘
```

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | shared | `src/features/settings/agents/` 全目录 Vitest 回归 + `npm run build` + 隔离运行服务下真实浏览器宽窄屏（1280px / 640px / 375px）遍历概览/工作/设置、验证停用 Popover 取消/Escape 回焦/确认、离线/失败重试、一键启用、设置页去重与 `owner_id` 兼容 |
| Desktop (macOS) | shared | 主窗口直接加载同一 Web 构建，无桌面宿主原生变更；由 Web 构建与真实界面验证覆盖 |
| Desktop (Windows) | shared | 共用同一 Web 构建，无 Windows 宿主原生变更 |
| iOS | native-sync | 原生 SwiftUI 改造概览首屏（`AgentsView.swift`）、工作顶栏（`AgentWorkView.swift`）、配置页同步（`AgentConfigView.swift`）与共享 `AgentLifecycleStore`（`AgentLifecycleView.swift`）；同时覆盖 `people` 与 `settings` 关键旅程；本地 iOS 单元测试 + `xcodebuild` 编译与模拟器 375pt / 大字号实机界面核对 |
| Node (macOS / Windows / Linux) | platform-exempt | 不涉及节点运行时、CLI 或协议变更，沿用既有生命周期停止与回执契约 |

## 随包内置 Skill 核对

- 核对 `packages/personal-assistant/assets/skills/` 后命中 1 处位置说明：
  - [packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md](../../../../packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md)（第 71 行）：原表述「均在配置页受控执行」需同步更新为说明智能体页顶部（概览/工作/设置等视图）可直接停用与启用（停用含轻量确认、启用一键直开），已停用的独立 Agent 永久删除仍在设置页受控执行。
- 其余专项 Skill 与 `nano-interactive-ui` 不涉及本次变更。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力与所需证据 |
|---|---|---|
| 代码、契约与内置说明 | Web `owner_id` 权限判定是否完整修复且不越权；Popover 焦点/层叠/`<form>` 安全与旧 CSS 清理是否到位；iOS 共享 `AgentLifecycleStore` 是否消除重复轮询、顶栏跨 Tab 不受 `root` 门禁、三页即时同步且分离停用与在线状态；delta-spec、随包 `nanoassistant-docs` 与 `check_platform_parity.py` 是否全部闭环 | `change-code-review`、`agent-context-review`（完整 diff、Vitest 全目录回归、iOS 编译/测试、`docs_check.py` 与 `check_platform_parity.py`） |
| 双端交互与视觉体验 | Web 宽窄屏（1280px / 640px / 375px，概览/工作/设置）顶栏刹车是否一眼可达且不抢「发消息」主权重、Popover 定位与回焦是否干净、设置页底部无重复按钮；iOS 概览首屏与工作顶栏（375pt 与大字号）刹车是否一步直达且不遮挡标题/日志 | `frontend-experience-review`、`product-journey-review`（Web 真实页面截图与受控状态交互验证；iOS 模拟器概览/工作/配置/确认框实测截图） |

## 契约层增量 (delta-spec)

- [specs/im/agents-nodes.md](specs/im/agents-nodes.md)：更新 `Requirement: 真人管理者可以独立启用和停用 Agent`，明确 Web/桌面端顶部跨子页常驻刹车、停用轻量二次确认、启用一键直开、设置页去重与 `owner_id` 权限对齐。
- [specs/im/ios-client.md](specs/im/ios-client.md)：更新 `Requirement: 原生客户端提供 Agent 停用与重新启用控制`，明确 iOS 概览首屏与工作顶栏直达刹车、去除「管理助手」二级菜单、保留原生确认与一键启用，以及概览页独立展示已停用与节点在线状态。

## 风险与回退

- **风险 1：窄屏顶栏拥挤（Web 375px / iOS 375pt）** — 同时展示头像、长名称、`已停用` 徽标、停用按钮、⚙️ 和「发消息」可能挤占标题宽度。对策：Web 使用简洁可见文案「停用 / 启用」并清理 `<=450px` / `<=540px` 冲突规则使 `.agent-actions` 整组自然换行；iOS 概览页将刹车与「发消息」并排于首屏操作行、工作页使用紧凑顶栏按钮并在 375pt 及 Dynamic Type 下实机截图核验。
- **风险 2：Web Popover 与表单/模态层冲突** — 确认按钮漏写 `type="button"` 或 `z-index` 不当可能触发保存或盖过弹窗。对策：强制 `createPortal(..., document.body)` + 显式 `type="button"` + `z-index: 90` + 点击确认即关闭，并以测试断言未提交配置草稿保持原值且不发出 `PATCH /config`。
- **风险 3：现有前端测试选择器变更** — 传入已保存 `name` 及增加轻量确认后，既有单测需同步适配「点停用 → 点确认停用」两步及新 `aria-label`。对策：M1 同步更新并运行 `src/features/settings/agents/` 全目录测试。
- **回退**：纯客户端 UI 与文档变更，无数据库迁移与协议变更，按提交回退即可无损恢复。

## 一次性部署迁移

无。

## Runbook for Reviewer

1. **Web / 桌面端验证**：
   - 单测与构建：`cd src/IM/frontend && npm test -- src/features/settings/agents/` 与 `npm run build`。
   - 真实界面验收：使用 `./scripts/e2e-up.sh --profile daily`（或隔离 worktree 服务）启动独立 IM + Node，在 Chromium 1280×800、640×800 与 375×812 宽度下打开 Personal Agent 与普通智能体的「概览」「工作」「能力」「自动化」「设置」页，验证：
     - 顶栏刹车跨子页常驻、视觉层级克制清晰、无旧灰字样式覆盖；
     - 点击「停用」弹出锚定 Popover（取消/Escape 关闭并回焦触发按钮、不发请求；确认后立即收起并进入停用中 → 已停用，不保存/不丢草稿）；
     - 已停用态名称旁显示「已停用」且保留节点在线/离线状态，顶栏变为「启用」且一键恢复；
     - 设置页底部无重复停用按钮且无空 `.agent-management` 区块，非个人助手停用后底部正常展示永久删除入口；
     - 非主人访客视角与聊天页均无启停按钮。
   - 验收完成后执行 `./scripts/e2e-down.sh` 回收临时服务。
2. **iOS 端验证**：
   - 使用独占 `NANO_IOS_BUILD_ROOT` 与独立模拟器执行 `./src/IM/ios/scripts/build.sh test`（及按需 `./src/IM/ios/scripts/build.sh journey`），并在模拟器（含 375pt 与大字号）核对：
     - 概览页首屏操作行直达刹车、原位提示无重复「已停用」胶囊、名称下方「已停用」与在线状态独立并存；
     - 工作页跨「工作记录 / 派工关系 / 关联执行」三个 Tab 顶栏刹车常驻吸顶、不再出现在 `...` 二级页；
     - 概览 / 工作 / 配置三页任一处启停后返回另一页零延迟同步；
     - 确认弹框标题含智能体名称，启用与重试一键直发。
3. **文档与平台一致性检查**：
   - `.venv/bin/python scripts/docs_check.py` 与 `.venv/bin/python scripts/check_platform_parity.py`。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | Web / 桌面端顶部刹车、轻量确认与权限修复 | Gate 2 | A | `src/IM/frontend/src/features/settings/agents/`、`packages/personal-assistant/assets/skills/nanoassistant-docs/` | 顶栏跨子页常驻、Popover 确认（含回焦/`z-index`/防提交）与一键启用/重试、设置页去重与空容器清理、旧 CSS 清理与宽窄屏适配、`owner_id` 修复与 `?view=work` 删除态保护、随包说明同步、`src/features/settings/agents/` 全目录 Vitest 全绿与前端构建通过 |
| M2 | 原生 iOS 概览首屏、工作顶栏刹车与三页实时同步 | Gate 2 | A | `src/IM/ios/NanoIM/Features/Agents/`、`src/IM/ios/Tests/` | 共享 `@Observable AgentLifecycleStore` + `crewdenAgentLifecycleChanged` 广播；移除 `··· 管理助手` 折叠与二级页入口；概览首屏直达刹车且去重胶囊、独立展示在线状态；工作页跨 3 Tab 顶栏常驻且 `root == nil` 不误报离线；配置页同步接入通知与带名确认标题；iOS 编译与相关单测通过 |
| M3 | 跨端实测验收、独立审查与契约归档 | M1, M2 | B | `docs/specs/im/`、`docs/changes/feat-978-agent-stop-brake/` | Web 宽窄屏与 iOS 模拟器实测验证通过，独立代码/体验/Context 审查全绿，`check_platform_parity.py` 通过，归并 delta-spec 与收尾准备 PR |
