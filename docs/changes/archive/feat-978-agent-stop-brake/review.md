# feat-978 · 智能体停用刹车重设计审查

## 范围与版本

- validated_at: `ac93cf5ec`
- effective_through: `ac93cf5ec`
- executed_base: `b72e4857d`（`origin/develop`）
- effective_base: `9278d2134`（已同步合并最新 `origin/develop`，增量仅含不重叠的 `feat-976-desktop-quit`、`bugfix-977-invalid-history-card` 与 `feat-979-message-link-and-forward`，仅解决 `docs/specs/im/ios-client.md` 顶行 `> 对齐:` 标记冲突并保留双方全部契约）
- 需求与技术边界见 [spec.md](spec.md)、[design.md](design.md)、[design-review.md](design-review.md) 及两份 delta-spec（[specs/im/agents-nodes.md](specs/im/agents-nodes.md)、[specs/im/ios-client.md](specs/im/ios-client.md)）。
- 范围覆盖 Web / 桌面端共享前端、原生 iOS 客户端、随包产品手册 [web-im-and-agents.md](../../../../packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md) 及现行 IM 契约归并；不修改后端协议、节点停止执行语义、聊天页入口或永久删除流程。

## 审查结果

| 能力 | 审查范围与方式 | 判断 | 证据与边界 |
|---|---|---|---|
| `change-code-review` | 独立代码与契约审查（只读 research subagent `25626941-4365-4fd6-a3e8-6a214e4ca149`，Round 1 → Round 2 复审） | pass | 核对 Web `owner_id` 统一判定（`agent-ownership.ts`）、Popover 焦点/Escape/层叠/`<form>` 安全/切换 `agentKey` 重置、设置页底部去重与空容器消除、`?view=work` 删除态保护，以及 iOS `AgentLifecycleStore` 跨页广播、修订号防回退、重入守卫、`AgentWorkView` 跨 3 Tab 顶栏常驻与 `root == nil` 离线兜底；Web 40 文件 / 426+ 用例与 `tsc -b && vite build` 全绿，iOS 5 套件 46 项单测 + `lifecycleStoreSyncsBroadcastsConvergesConfirmationAndRespectsOnlineState` + `check-http-transports.py` + `native-http-projections.ts` 全绿；两份 delta-spec 已精确归并至 `docs/specs/im/agents-nodes.md` 与 `docs/specs/im/ios-client.md`。 |
| `agent-context-review` | 独立随包 Skill 与模型可见文档审查（`25626941-4365-4fd6-a3e8-6a214e4ca149`） | pass | 核对 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md` 已同步为「顶部停用/启用（停用含轻量确认、启用一键直开），永久删除在设置页底部受控执行」；检索全部随包 Skill 确认无残留过时位置说明。 |
| `frontend-experience-review` | 独立视觉与交互体验审查（`25626941-4365-4fd6-a3e8-6a214e4ca149` Round 2 + Round 3 实看 Chromium 1280px / 375px 截图 + SwiftUI 布局核查） | pass | 实拍核验最终方案 1（第一行恢复原版干净 `[⚙️] [💬 发消息]`，第二行导航 Tab 最右侧放无框极简 `⏻ 停用 / ▷ 启用`）的 1280px 与 375px 实图：视觉克制零突兀、Popover 右对齐锚定无裁切无抖动、已停用徽标与在线状态独立并存、375px 单行平衡排布且补充横向滚动兜底；用户已看图认可并授权合入；iOS 概览首屏与工作顶栏布局经源码审查并补充 Accessibility Dynamic Type `VStack` 适配。 |
| `product-journey-review` | 独立核心产品旅程核验（`25626941-4365-4fd6-a3e8-6a214e4ca149` + Playwright 实机流程 + Vitest/Swift 回归） | pass | Web 真实 Chromium 跑通「概览 → 点停用弹出确认 → 取消不发请求 → 确认停用 → 已停用与在线并存 → 切工作页仍可见 → 一键启用恢复 → 设置页底部无重复按钮与空容器」，且覆盖 `user.id !== user.owner_id` 存量账号；iOS 概览/工作/配置三页同步逻辑与确认契约通过源码审查、编译与 46 项单测验证（未另采 iOS 模拟器实拍 UI 截图，已于交付边界如实记录）。 |

## Findings 与关闭

1. **[WARNING → Closed] iOS `AgentLifecycleStore` 广播与在途 `refresh()` 修订号竞态及 `actionError` 残留**（`AgentLifecycleView.swift`）：`applyBroadcast` 现已递增 `requestGeneration += 1` 并清空 `actionError`；`refresh` 增加 `refreshing` 防重入守卫（同步消除首帧重复并发 `GET /lifecycle`）、拒绝旧修订号回退（`value.revision < current.revision`）并在更高修订号到达时清空 `actionError`；清理未调用的 `hasFeedback` 死代码并补充单测。
2. **[WARNING → Closed] Web Popover 切换 `agentKey` 时条件门禁导致未无条件收起**（`agent-lifecycle.tsx`）：拆出独立的 `useEffect(() => { setConfirmOpen(false); }, [agentKey])`，并在 `agent-lifecycle.test.tsx` 补充切换两个已启用 Agent 时自动关闭 Popover 的回归用例。
3. **[Suggestions → Closed]**：iOS `AgentProfileView` 补充 `typeSize.isAccessibilitySize` 切换 `VStack` 防大字号截断；Web `.im-agent-lifecycle-popover button:focus-visible` 补充焦点环；`personal-agent-entry.tsx` 兜底 `owner_id` 统一至 `ownerIdForUser(user)`；按用户看图反馈迭代至方案 1（Tab 栏最右侧无框极简 `⏻ 停用 / ▷ 启用`，375px `.agent-tabs` 补 `overflow-x: auto` 兜底）并经独立 Round 3 复审 **Approved**。

## 流程收口

- 总体裁决：Approved
- 开放问题：无
- 验证边界说明：Web / Desktop 经真实 Chromium 1280px 与 375px 全流程交互与截图验证；iOS 经完整 Xcode Simulator 编译、5 套件 46 项单元测试与新增 `AgentLifecycleStore` 广播同步单测通过，未另行录制 iOS 模拟器交互截图/录屏。
- 后续清理：PR 合并前按规则保留开发 worktree（`.worktrees/feat-978-agent-stop-brake`），并已清理临时构建目录 `/tmp/nano-ios-build-feat-978`。
