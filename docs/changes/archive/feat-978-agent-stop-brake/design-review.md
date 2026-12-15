# feat-978 设计审查

## Round 1

- reviewer: 独立 Gate 2 Design Reviewer（只读 research subagent `54f91f69-8a76-4daf-a134-cd7e0b965f89`），基线 `8afca2a02`
- review_mode: `full`（首次 Gate 2 独立文档审查）
- completed_at: `2026-12-14T17:54:47+09:00`

### Verdict

**Changes Requested**（2 CRITICAL / 4 WARNING）

### Coverage 与证据

- 核对单元文档：`spec.md`、`design.md`、`specs/im/agents-nodes.md`、`specs/im/ios-client.md`。
- 核对 Web 源码：`agent-detail-page.tsx`、`agent-profile-page.tsx`、`agent-lifecycle.tsx`、`agent-detail-navigation.tsx`、`agent-details.css`、`agent-settings.css`、`bind-anchored-popover.ts`、`global.css`、`agent-directory.tsx`、`personal-agent-entry.tsx`。
- 核对 iOS 源码：`AgentLifecycleView.swift`、`AgentsView.swift`、`AgentWorkView.swift`、`AgentConfigView.swift`、`AgentDirectory.swift`、`AgentOverview.swift`。
- 核对服务端、现行契约与门禁：`apps/im-server/src/agent-lifecycle.ts`、`contacts.ts`、`docs/specs/im/agents-nodes.md`、`docs/specs/im/ios-client.md`、`packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md`、`scripts/ci_change_scope.py`、`scripts/check_platform_parity.py`。

### Issues

1. **[CRITICAL]** iOS `AgentWorkView` 顶栏刹车不能沿用 `if let root, tab == .records` 门禁，需跨全部 Tab 且独立于 `root` 加载态常驻；`root == nil` 时不误报节点离线；`.confirmationDialog` 须挂在外层视图而非 `ToolbarItem` 内部。
2. **[CRITICAL]** iOS `AgentProfileView` 头部「已停用」胶囊与刹车控件数据源割裂，存在同屏矛盾与双胶囊风险，且从配置/工作页返回概览页可能出现 0–3 秒陈旧闪现；需共享 `@Observable AgentLifecycleStore`、头部与状态条去重，并通过进程内通知与 `onAppear` 实现三页零延迟同步。
3. **[WARNING]** Web 现有 `agent-details.css:27-31` 高优先级灰字无边框规则及 `<=450px` / `<=540px` / `<=767px` 冲突断点与设计冲突，须明确替换与整理。
4. **[WARNING]** Web 锚定 Popover 需补齐 `role="dialog"`、`aria-modal="false"`、`tabIndex={-1}`、Escape/取消显式回焦触发按钮、`position: fixed; z-index: 90`、以及点击确认停用后立即收起与防重复提交契约。
5. **[WARNING]** Web `AgentProfilePage`（`?view=work`）需带 `!deletionState` 保护并按需展示 `AgentDeletionStatus`；Popover 标题与 `aria-label` 须传已保存名称而非 `draft.display_name`；`.agent-management` 容器仅在存在永久删除控件时渲染。
6. **[WARNING]** 修改 `agent-detail-page.tsx` 与 `web-im-and-agents.md` 会触发 `check_platform_parity.py` 的 `settings/iOS` 门禁，需在 `AgentConfigView.swift` 同步接入跨页生命周期通知或规范登记 `retained`。

### Recommendations

- iOS 确认弹框标题带出目标智能体名称（`停用 <name>？`）。
- 核验 iOS `AgentWorkView` 在 375pt 与大字号下的顶栏紧凑排版，以及 `AgentProfileView` 次行并存「已停用 + 在线 + 管理人」防挤压。
- Web 抽离共享 `isOwnedAgentContact` helper 统一 `owner_id` 判定，并将 `src/features/settings/agents/` 全目录单测纳入 M1 回归。

## Round 2

- reviewer: 独立 Gate 2 Design Reviewer（只读 research subagent `54f91f69-8a76-4daf-a134-cd7e0b965f89`），基线 `8afca2a02`
- review_mode: `incremental`（Round 1 阻塞项复审）
- completed_at: `2026-12-14T17:57:22+09:00`

### Verdict

**Approved**（0 CRITICAL / 0 WARNING）

### Round 1 问题闭环核验

1. **[CRITICAL → Closed]** iOS `AgentWorkView` 顶栏刹车明确仅受 `sessionID == nil && canManage` 控制（跨全部 3 个 Tab、独立于 `root` 加载态），`root == nil` 不误报离线，`.confirmationDialog` 挂载在外层视图并自动收敛。
2. **[CRITICAL → Closed]** iOS `AgentProfileView` 挂载共享 `@Observable AgentLifecycleStore`，头部「已停用」胶囊与刹车同源联动，操作行下方不重复渲染胶囊，且通过 `crewdenAgentLifecycleChanged` 广播与 `onAppear` 实现概览/工作/配置三页零延迟同步。
3. **[WARNING → Closed]** Web 明确移除/替换 `agent-details.css:27-31` 旧高优先级灰字规则，统一清理 `<=450px` / `<=540px` / `<=767px` 冲突断点与顶栏换行等高约束。
4. **[WARNING → Closed]** Web Popover 补齐 `position: fixed; z-index: 90`、`role="dialog"` / `aria-modal="false"` / `tabIndex={-1}`、Escape 与取消显式回焦触发按钮、全按钮 `type="button"`、点击确认即收起与状态自动收敛。
5. **[WARNING → Closed]** Web `?view=work` 补齐 `!deletionState` 保护与 `AgentDeletionStatus`；强制传入已保存名称（禁止 `draft.display_name`）；`.agent-management` 仅在存在永久删除控件时渲染。
6. **[WARNING → Closed]** `AgentConfigView.swift` 同步纳入 M2 接入生命周期广播与带名称确认标题，自然覆盖 `settings/iOS` 五端旅程门禁。

### 实施备忘

- M2 实现 `AgentProfileView` 头部「已停用」胶囊时，保持 `lifecycle.readFailed == true` 下的回退语义与既有 `AgentLifecycleControls`（`!readFailed`）一致。
