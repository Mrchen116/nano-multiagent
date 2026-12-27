# Review: bugfix-1153-chat-scroll-jump-and-history-flash

- **Verdict**: Approved
- **Reviewed HEAD**: `da555a56a75d27401734952f49fcf72669d0e31d`
- **validated_at**: `da555a56a75d27401734952f49fcf72669d0e31d`
- **Base Ref**: `origin/develop`
- **Reviewer**: Independent Code Reviewer (`change-code-review`, read-only subagent)
- **Open Questions**: None (closed)

## 审查结果

| 审查维度 | 判断 | 说明 |
|---|---|---|
| Overall Review | `Approved` | Round 1 提出的全部 4 项 Medium 与 2 项 Low 问题均已闭环修复并在 Round 2 独立复审通过 |
| CSS Stability (`global.css`) | `pass` | 已移除 `.chat-bubble` 的 `content-visibility: auto; contain-intrinsic-size: auto 96px`，无残留同规则，注释清晰记录 WebKit / WKWebView 塌陷与连续滚动跳段约束 |
| Desktop History Cache (`desktop-history-view.tsx`) | `pass` | `lastLoadedRef` 按 `(session, origin, userId, generation, id, root)` 严格隔离；同域在途更新同步裁剪被淘汰/遗忘 ID，退出/切换/`invalidate` 及非在途错误/`null` 落盘均立即清空缓存，零跨会话与失败复活残留 |
| Main Chat Browsing Anchor (`use-message-scroll.ts`) | `pass` | 浏览态 `ResizeObserver` 覆盖主聊及 `isHistoryContext`（仅 `!isHistoryContext` 允许贴底）；水平 `clientWidth` 变化时刷新基线而不与 `useReflowReadingAnchor` 争抢 `scrollTop`；`pendingProgrammaticScroll` 正确处理异步图片两帧解码竞态并抑制 `onLoadOlder` 连锁触发 |
| Thread Column Browsing Anchor (`thread-column.tsx`) | `pass` | 引入 `recordThreadGeometry`、`writeThreadScrollTop` 与 `pendingProgrammaticScrollRef`，统一接管 `ResizeObserver`、`loadOlder` 锚点恢复、贴底写入与 `useReflowReadingAnchor`；`trackScroll` 抵御两帧解码竞态，水平 resize 后纵向补偿持续生效，`[conversation.id, rootId]` 切换重置状态 |
| Image Prefetch (`message-image.tsx`) | `pass` | `PrivateMessageImage` 将最近 `.chat-pane-messages` 传入 `IntersectionObserver` 的 `root` 并配 `rootMargin: "600px 0px"`，解除滚动容器裁切，真实实现提前约一屏预取 |
| Geometry Helpers (`message-scroll-geometry.ts`) | `pass` | `historyAnchorAt` / `restoredScrollTop` 保留高消息行内非负偏移并兼容 jsdom `offsetHeight === 0`；`captureViewportReadingAnchor` / `viewportReadingAnchorDelta` 准确计算视口中线锚点位移并忽略 `<= 1px` 亚像素抖动 |
| Scope & Regressions | `pass` | 改动严格聚焦 `bugfix-1153`，零 `feat-1144` 未读锚点或话题标题混入；11 个相关 Vitest 文件 `335/335`、`tsc -b` 与 `git diff --check` 全绿 |
| Test Coverage | `pass` | `message-scroll-geometry.test.tsx` 与 `scroll-anchoring-regression.test.tsx` 完整覆盖高行历史锚点、CSS 守卫、Desktop 历史缓存/隐私/错误清缓存、主聊与话题浏览态 `ResizeObserver` 补偿、两帧解码竞态、水平 resize 后纵向补偿及图片 `root`/`rootMargin` 预取 |
| Design / Fix Alignment | `aligned` | 实现、测试与 `fix.md` 描述的根因、修复及验证结论完全一致，unit ID 已规范为全局唯一的 `bugfix-1153` |
| Spec Delta | `no spec delta` | Bugfix lite，修复既有聊天滚动锚定、图片预取与 Desktop 本地历史挂载缺陷，未新增或变更长期 spec 契约 |

## Review Rounds

1. **Round 1 — Changes Requested** (`cd157a771eacb9640d51186b311d84acaf403d33`, 原编号 `bugfix-1148`)：
   - **Medium #1** (`desktop-history-view.tsx`)：同域 `session.read()` 失败或返回 `null` 后未清空 `lastLoadedRef.current`，后续 `isFetching` 会复活旧行；`matchesScope` 未比对 `session` 实例引用。
   - **Medium #2** (`use-message-scroll.ts`、`thread-column.tsx`)：水平 resize（`clientWidth` 变化）且 `useReflowReadingAnchor` 未写 `scrollTop` 时，`lastClientWidth` / `lastSizeRef.current.clientWidth` 永久陈旧，导致后续垂直展开锚点补偿全部失效；`ThreadColumn` 未向 `useReflowReadingAnchor` 传 `writeScrollTop`。
   - **Medium #3** (`thread-column.tsx`)：缺少 `pendingProgrammaticScroll` 保护，无法抵御 `PrivateMessageImage` 两帧解码竞态（`71px -> 0px -> 457px`）；`loadOlder` 恢复后未同步更新几何与锚点；`[conversation.id, rootId]` 切换未防御性重置滚动 ref。
   - **Medium #4** (`message-image.tsx`)：`IntersectionObserver` 未传滚动容器 `root`，在 `.chat-pane-messages`（`overflow-y: auto`）裁切下 `rootMargin: "600px 0px"` 实际未生效。
   - **Low #5** (`use-message-scroll.ts`)：`isHistoryContext` 整段跳过 `ResizeObserver`，历史上下文浏览态缺少异步展开补偿。
   - **Low #6**：缺少主聊/话题 `ResizeObserver` 补偿、两帧解码竞态、水平 resize 后垂直展开、错误清缓存及图片 `root`/`rootMargin` 的 Vitest 回归测试。
2. **Round 2 — Approved** (`da555a56a75d27401734952f49fcf72669d0e31d`, 重编号为 `bugfix-1153`)：
   - 逐行核对 `cd157a771..da555a56a` 全部改动与新增测试 `scroll-anchoring-regression.test.tsx`，确认 Round 1 全部 4 项 Medium 与 2 项 Low 问题均已准确闭环，无新增回归或范围溢出。
   - 独立执行验证：11 个前端相关 Vitest 测试文件 `335/335` 全部通过（含 `scroll-anchoring-regression.test.tsx`、`message-scroll-geometry.test.tsx`、`message-pane.test.tsx`、`thread-column.test.tsx`、`message-image.test.tsx`、`desktop-read-history.test.tsx`、`desktop-history-recovery.test.tsx` 等），`./node_modules/.bin/tsc -b --pretty false` 零错误，`git diff --check` 零问题。

## 流程收口

- 受审提交：`da555a56a75d27401734952f49fcf72669d0e31d`
- 独立审查结论：Approved
- 开放问题：无
