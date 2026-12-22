# bugfix-1079: 修复聊天消息列表「回到底部」点击弹回与滚不到底

## Relations

- Related: `src/IM/frontend/src/features/chat/components/message-pane.tsx`、`src/IM/frontend/src/features/chat/chat-workspace-page.tsx`、`src/IM/frontend/src/styles/global.css`

## 原始报告

> 按项目 AGENTS.md 的默认开发流程（`change-workflow`，基于 `origin/develop` 建独立 git worktree 与 Bugfix lite change unit，走完实现、测试、审查并提 PR 到 `develop`，PR 正文按 `.github/pull_request_template.md` 用中文撰写），彻底修复前端聊天消息列表「回到底部」点击弹回、滚不到底的问题（问题 #5）。
>
> ### 已对齐的根因（commit `9088db43e`）
> 涉及 `src/IM/frontend/src/features/chat/components/message-pane.tsx`（约 L1123-1534）与 `src/IM/frontend/src/styles/global.css`（L6905-6908）：
> 1. **回底途中误触发加载历史**：`maybeLoadOlderFromScroll`（L1165-1171）只判断 `el.scrollTop <= scrollable / 3`，不检查回底状态或滚动方向。用户在顶部区域点“回到底部”时，`smooth` 动画前几帧仍在阈值内，立即触发 `onLoadOlder()` → 捕获顶部锚点 → 数据返回后 `restoreHistoryAnchor()` 强写 `el.scrollTop` 打断平滑滚动并拉回顶部。
> 2. **加载进行中点回底，未作废在飞历史锚点**：若点击“回到底部”时 `isLoadingHistory` 已为 `true`，`scrollToLatestBottom` 未清空 `historyAnchorRef` / `returnPosition`，`restoreHistoryAnchor` 也不检查回底意图，请求返回仍将视口拉回顶部。
> 3. **`content-visibility: auto` 导致 `smooth` 锁定偏小的估算高度**：`.chat-bubble` 启用了 `content-visibility: auto; contain-intrinsic-size: auto 96px`。长距离 `scrollTo({ top: el.scrollHeight, behavior: "smooth" })` 在点击瞬间锁定估算高度，途中真实高气泡展开导致 `scrollHeight` 增大，动画停在距底 > 200px 处并重新弹出 pill。
> 4. **用 `scrollTop < lastScrollTop - 2` 猜测用户上滑不可靠**：DOM 高度变化或锚点写入也会让 `scrollTop` 变小，误取消回底追踪。

## 现象 / 复现

1. 会话存在更早历史（`hasMoreHistory=true`）时，用户在列表顶部区域点击「回到底部」，平滑滚动前几帧仍在顶部 `scrollable / 3` 阈值内，立即误触发 `onLoadOlder()` 并在请求返回后把视口拉回顶部。
2. 历史请求正在进行（`isLoadingHistory=true`）时点击「回到底部」，请求完成后仍执行 `restoreHistoryAnchor()` 将视口强行拉回顶部。
3. 长会话启用了 `.chat-bubble` 的 `content-visibility: auto; contain-intrinsic-size: auto 96px`，用户从较远位置点击「回到底部」时，`smooth` 动画锁定初始估算高度，气泡展开增大 `scrollHeight` 后动画停在距底超过 `200px` 处并重新弹出「回到底部」按钮。
4. 回底过程中若因 DOM 高度变化或锚点写入使 `scrollTop` 小幅回退（`< lastScrollTop - 2`），旧逻辑误判为用户上滑并取消回底追踪。

## 根因

1. `maybeLoadOlderFromScroll` 未检查当前是否处于回底/跟随状态及滚动方向，且阈值为无上限的 `scrollable / 3`。
2. `scrollToLatestBottom` 未作废在飞的历史锚点与 `returnPosition`，`captureHistoryAnchor`/`restoreHistoryAnchor` 也未与回底状态协同。
3. 任意距离的「回到底部」均使用 `behavior: "smooth"`，缺少距离分级与落地贴底收敛，无法吸收 `content-visibility: auto` / 媒体 / 卡片展开引起的长距离高度增长。
4. 滚动追踪散落在 `nearBottomRef`、`scrollingToBottomRef`、`historyAnchorRef`、`skipNextMessageAutoScrollRef` 多个 ref 中，并用 `scrollTop < lastScrollTop - 2` 猜测用户上滑，混淆了真实用户手势与程序性滚动/布局变化。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| M1-fix | 3 态滚动状态机（`following` / `browsing` / `jumping`）、真实用户手势打断、距离分级回底、在飞历史锚点作废、`maybeLoadOlderFromScroll` 收紧及首屏自动补拉/阅读位置恢复是否完整且无回归 | change-code-review | 前端 Vitest 单测与集成测试、独立代码审查 3 轮复审通过、`tsc -b` 对修改文件零错误 |

**关键旅程录屏**: 不录：纯聊天消息列表滚动状态机缺陷修复，无新页面或视觉样式改动（保留 `.chat-bubble` 的 `content-visibility: auto` 优化）。

## 修复

1. **显式 3 态滚动状态机（`following` / `browsing` / `jumping`）**：
   - `src/IM/frontend/src/features/chat/components/message-pane.tsx`：将原本分散的 `nearBottomRef`、`scrollingToBottomRef`、`historyAnchorRef`、`skipNextMessageAutoScrollRef` 收拢为单一 `scrollStateRef`（含 `mode`、`lastScrollTop`/`lastScrollHeight`/`lastClientHeight`、`pendingProgrammaticScroll`、`historyAnchor`、`anchorEpoch`、`skipNextAutoScroll`、`unseenDuringJump`、`jumpTimer`、`cleanupScrollEnd`）。
   - 移除 `scrollTop < lastScrollTop - 2` 猜测上滑的逻辑。在 `jumping` 态仅允许真实用户手势（向上 `wheel`、单指累计上滑 `touchmove`、经典/12px 覆盖滚动条与中键 `pointerdown`、非输入/ARIA 交互控件的上翻键 `ArrowUp`/`PageUp`/`Home`/`Shift+Space`）或显式消息跳转打断至 `browsing`；`following` 态下布局/高度变化（`scrollHeight` 改变或 `clientHeight` 缩小）自动重贴底而不误入 `browsing`。
   - 新增 `unseenDuringJump` 临时计数：回底途中到达的新消息不立即重弹 pill，成功贴底则清零，中途被用户手势打断则汇入 `unseenWhileScrolledUp`。
2. **回底策略按距离分级与贴底收敛（保留 `content-visibility: auto`）**：
   - 短距离（`distanceFromBottom <= 1.5 * clientHeight`）：保留 `behavior: "smooth"`，进入 `jumping` 态隐藏 pill 并禁止触发历史加载；在 `scrollend` 或 700ms 兜底定时器触发时执行贴底校验，若距底仍 `> NEAR_BOTTOM_PX` 则立即 `instant` 补齐贴底并切入 `following`。
   - 长距离（`> 1.5 * clientHeight`）：直接调用 `jumpInstantToBottom`（`scrollTo({ top: scrollHeight, behavior: "instant" })`，含未移动/同步展开兜底赋值）并立刻切入 `following`，由 `ResizeObserver` 与 `handleMessagesScroll` 持续吸收 `content-visibility: auto`、图片或卡片展开引起的尾部高度变化。
3. **点击回底与发送消息立刻作废在飞历史锚点**：
   - 新增 `invalidateHistoryAnchor()`（清空 `historyAnchor`、`skipNextAutoScroll`、`returnPosition`、`oldestRequestedForReturn` 并递增 `anchorEpoch`），在 `scrollToLatestBottom()`、会话切换以及用户发消息（`forceSendFollow`，前置到 `returnPosition` / `isHistoryContext` / `skipNextAutoScroll` / `historyAnchor` 早退之前）时立即执行。
   - `captureHistoryAnchor()` 在 `jumping` 态以及短屏 `following && scrollHeight <= clientHeight` 自动补拉期间跳过捕获；`restoreHistoryAnchor()` 校验 `anchor.epoch` 与状态后恢复位置，按最终 `distanceFromBottom` 决定保持 `following` 或进入 `browsing`，同时在当次提交保持 `skipNextAutoScroll = true` 避免同帧覆写。
4. **收紧 `maybeLoadOlderFromScroll` 与程序性滚动保护**：
   - 仅在 `browsing` 态、非向下滚动（`!isDownwardScroll`）且 `el.scrollTop <= Math.min(600, scrollable / 3)` 时触发 `onLoadOlder`。
   - `writeScrollTop()` 与 `jumpInstantToBottom()` 仅在实际改变 `el.scrollTop` 时武装 `pendingProgrammaticScroll`（避免浏览器钳位 no-op 写入吞掉后续真实滚动）；`browsing` 态下若 `pendingProgrammaticScroll` 命中且仅因 `content-visibility` 改变了 `scrollHeight`，仍抑制立即连锁补拉历史。
   - 保留首屏内容不足一屏时的 `useEffect` 自动补拉与既有 `returnPosition` 阅读位置恢复逻辑。
5. **程序性消息定位跳转协同**：
   - 新增导出 `notifyMessageScrollerNavigation(target)` 并在 `message-pane.tsx`（乐观引用/回复引用/正文跳转及移动端收起话题回到视口上方根消息）与 `chat-workspace-page.tsx`（搜索定位、未读话题跳转）的 `scrollIntoView` 调用前派发 `nano:chat-navigate-message` 冒泡事件，确保从底部跳转查看历史消息时先切入 `browsing`，不会被随后的 `scrollHeight` 变化拉回底部。

## 验证

- **定向 Vitest 测试（7 文件，271/271 全部通过）**：
  - `src/IM/frontend` 下执行 `./node_modules/.bin/vitest run src/features/chat/components/message-pane.test.tsx src/features/chat/components/draft-sidebar-scroll-fixes.test.tsx src/features/chat/components/sidebar-nav-and-scroll.test.tsx src/features/chat/chat-public-visitor.test.tsx src/features/chat/chat-workspace.integration.test.tsx src/features/chat/chat-source-navigation.test.tsx src/features/chat/components/message-replies.test.tsx` → `Test Files 7 passed (7), Tests 271 passed (271)`。
  - 覆盖：顶部区域 `hasMoreHistory=true` 短/长距离回底不触发 `onLoadOlder`、不弹回；`isLoadingHistory=true` 在飞期间点回底 / 发消息 / 中途打断均不回拽；长距离回底 + `ResizeObserver` / `scrollHeight` 动态增长稳定贴底且 pill 不重现；短距离回底 700ms 兜底定时器与 `unseenDuringJump` 汇入；顶部 600px 阈值上限与向下滚动不误触发；真实手势（`wheel`、单指 1px 累计 `touchmove`、忽略多指切换、12px 覆盖滚动条 `pointerdown`、非输入/ARIA 控件 `PageUp`）打断回底；短屏自动补拉保持 `following`；`restoreHistoryAnchor` 钳位 no-op 与后续 `content-visibility` 高度变化防连锁触发；回复引用跳转先入 `browsing` 防拉回底部。
- **扩展聊天组件测试（Round 1 阶段执行）**：
  - `src/features/chat/components/`、`chat-source-navigation.test.tsx`、`streaming-render-and-polling.test.tsx` 共 58 个测试文件：57/58 通过（659/666）；唯一失败为 `new-group-modal.test.tsx`（7 例，`formatUnnamedGroupTitle is not a function`），系本地 worktree 软链复用主仓较旧的 `packages/product-contracts/lib/`（Dec 18 构建产物）所致，与本次改动无关（`message-pane` 相关测试全绿）。
- **TypeScript 与 Vite 构建说明**：
  - `tsc -b --pretty false` 过滤本次修改文件：仅报告与本次改动无关的 `chat-workspace-page.tsx(2054,26)`（同样源于主仓 `packages/product-contracts/lib/` 过旧），`message-pane.tsx`、所有测试文件及本次改动行均零错误。
  - `vite build` 已完成 2,132 个模块转换（含 `message-pane.tsx`），随后因主仓软链 `node_modules` 缺少新依赖 `@xterm/addon-fit` 中止；完整干净安装构建由 CI 覆盖。
- **`git diff --check`**：通过（无空白/冲突标记问题）。
- **独立代码审查**：3 轮独立只读审查（Round 1 `Changes Requested` → Round 2 `Changes Requested` → Round 3 `Approved`），详见 `review.md`。
