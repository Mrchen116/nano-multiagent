# Review: bugfix-1079-chat-scroll-to-bottom-bounce

- **Verdict**: Approved
- **Reviewed HEAD**: `db2ad0ba5daa01cdd1aead9e1be84de30a9a1727`
- **validated_at**: `db2ad0ba5daa01cdd1aead9e1be84de30a9a1727`
- **Reviewer**: Independent Code Reviewer (`change-code-review`, read-only subagent)
- **Open Questions**: None (closed)

## 审查结果

| 审查维度 | 判断 | 说明 |
|---|---|---|
| Overall Review | `Approved` | Round 1 与 Round 2 提出的所有高/中/低危问题均已闭环修复并在 Round 3 独立复审通过 |
| Scroll State Machine (`message-pane.tsx`) | `pass` | `following` / `browsing` / `jumping` 3 态收拢原散落 ref，仅真实用户手势或显式跳转可打断，布局/高度变化与钳位 no-op 写入不误判为用户上滑 |
| Distance-Tiered Jump & `content-visibility` | `pass` | 短距离（`<= 1.5 * clientHeight`）保留 `smooth` 并在 `scrollend` / 700ms 兜底时校验贴底；长距离直接 `instant` 切入 `following` 由 `ResizeObserver` 与 `handleMessagesScroll` 吸收尾部高度展开 |
| In-Flight Anchor Invalidation & Send Priority | `pass` | 点击回底、会话切换及用户发消息（`forceSendFollow` 前置）均立即作废 `historyAnchor` / `returnPosition` / `skipNextAutoScroll` 与 `anchorEpoch`；短屏自动补拉跳过锚点捕获并保持 `following` |
| History Preload & Navigation Coordination | `pass` | `maybeLoadOlderFromScroll` 限定 `browsing` + 非向下滚动 + `Math.min(600, scrollable / 3)`；`notifyMessageScrollerNavigation` 覆盖所有聊天内 `scrollIntoView` 跳转，防止高度变化拉回底部 |
| Test Coverage | `pass` | 7 个相关测试文件 271/271 全部通过，覆盖顶部回底、在飞加载、发消息抢占、长/短距离高度展开、手势打断、600px 上限、钳位 no-op、引用跳转等全部验收场景 |
| Design / Fix Alignment | `aligned` | 实现与 `fix.md` 及用户对齐的商业 IM 3 态根因方案一致，保留 `.chat-bubble` 的 `content-visibility: auto` 优化 |
| Spec Delta | `no spec delta` | Bugfix lite，修复既有聊天滚动行为缺陷，未新增或变更长期 spec 契约 |

## Review Rounds

1. **Round 1 — Changes Requested**:
   - **High #1**: `forceSendFollow` 位于 `state.historyAnchor` / `state.skipNextAutoScroll` 早退之后，`isLoadingHistory=true` 期间发消息会被旧锚点吞掉。
   - **High #2**: `restoreHistoryAnchor()` 无条件置 `state.mode = "browsing"`，导致短屏自动补拉落底后卡在 `browsing`。
   - **Medium #3a/#3b**: `content-visibility` / `overflow-anchor` 引起高度变化与 `scrollTop` 回退时可能误入 `browsing` 或触发 `onLoadOlder` 连锁请求。
   - **Medium #4**: 浏览器钳位 no-op 写入仍武装了 `pendingProgrammaticScroll`。
   - **Medium #5**: `onTouchMove` 每帧覆盖基线且未跟踪 `touch.identifier`，慢速上滑与多指切换存在漏判/误判。
   - **Medium #6**: `OVERLAY_SCROLLBAR_HIT_PX = 20` 与 `.chat-pane-messages` 右侧 `padding-right: 20px` 重叠且未区分经典滚动条。
   - **Low #7/#8/#9 & Test Gaps**: 直接修改 `state.mode` 漏调 `cancelJumpTracking()`、`onKeyDown` 未跳过 ARIA 交互角色、回底途中新消息未在打断时汇入未读徽章、部分边界测试缺口。
2. **Round 2 — Changes Requested**:
   - Round 1 全部修复均验证通过，但发现 Round 2 收紧 `following` 高度变化保护引入 1 项回归：**Medium** — `scrollIntoView` 引用/定位跳转未提前通知滚动容器进入 `browsing`，途中 `scrollHeight` 变化会被误拉回底部；另附 1 项测试命名/断言补充（钳位 no-op）。
3. **Round 3 — Approved**:
   - 新增 `notifyMessageScrollerNavigation(target)` 派发 `nano:chat-navigate-message` 冒泡事件覆盖 `message-pane.tsx` 与 `chat-workspace-page.tsx` 全部聊天内 `scrollIntoView` 跳转；合并重复分支并补齐钳位 no-op 与回复引用跳转单测。无剩余阻塞或回归问题。

## 桌面原生验收表

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 快捷键 | macOS WKWebView | 不涉及 | — | — | — | 误命中：`message-pane.tsx` 的 `onKeyDown` 仅用 `event.metaKey \|\| event.ctrlKey \|\| event.altKey` 显式忽略所有修饰快捷键，未新增或拦截任何系统/应用快捷键，仅识别无修饰键的 `PageUp`/`ArrowUp`/`Home` 滚动打断手势。 |
| 快捷键 | Windows WebView2 | 不涉及 | — | — | — | 误命中：`message-pane.tsx` 的 `onKeyDown` 仅用 `event.metaKey \|\| event.ctrlKey \|\| event.altKey` 显式忽略所有修饰快捷键，未新增或拦截任何系统/应用快捷键，仅识别无修饰键的 `PageUp`/`ArrowUp`/`Home` 滚动打断手势。 |

## 流程收口

- 受审提交：`db2ad0ba5daa01cdd1aead9e1be84de30a9a1727`
- 独立审查结论：Approved
- 开放问题：无
