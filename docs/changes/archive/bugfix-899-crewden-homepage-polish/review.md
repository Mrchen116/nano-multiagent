# Review — bugfix-899-crewden-homepage-polish

## Round 1

- **Commit**: `63138cba6`
- **Reviewer**: Independent Code & UX Reviewer（未参与实现）
- **Scope**: `change-code-review` + `frontend-experience-review`（21 个变更文件、`before/after` 多视口指标、`public/og-image.png` 与 6 组改前/改后对比截图）

### Verdict

Changes Requested

### Findings

1. **[Major | CONFIRMED] F1 — 跨路由 SEO 元数据泄漏（`public-home-page.tsx`）**：
   - 离开 `/about` 进入 `/blog`、`/chat`、`/login` 或已登录用户访问 `/` 立即 `<Navigate to="/chat" />` 时，`<link rel="canonical">`、`<meta property="og:url">` 与营销页 `document.title` 未清理或未在重定向前跳过。
2. **[Minor | PLAUSIBLE] F2 — 英文窄屏移动端（390px / 375px）顶栏间距偏紧（`product-entry.css`）**：
   - 需收紧 `@media (max-width: 560px)` 顶栏间距与按钮字号，并在 390px / 375px 英文模式及 `/blog` 桌面端补充实测。
3. **[Minor | CONFIRMED] F3 — 尾部文案与死键清理（`zh.json` / `en.json`）**：
   - `zh.json` 中 `crewdenHome.capabilities.room.body` 仍有一处 `专职 AI` 未统一为 `专职 AI 同事`；`localDisclosure` 键已无引用可移除。

## Round 2

- **Commit**: `26d160a17`
- **Reviewer**: Independent Code & UX Reviewer

### Verdict

Approved

### Closure Summary

- **F1 Closed**：`PublicHomePage` 提前计算 `redirectTo` 并在重定向时跳过 `<head>` 写入，同时在 `useEffect` 返回清理闭包恢复 `document.title` 并移除/还原动态写入的 meta 与 `canonical` 标签；新增 2 条单测覆盖卸载清理与 `restoreSession` 跳转无泄漏，`/blog` 实测 `canonical: null`。
- **F2 Closed**：收紧 `<= 560px` 顶栏内边距与字号；Playwright 实测英文 `390px`（`overflowX: false`，品牌与操作区间距 39px）、`375px`（`overflowX: false`，间距 24px）以及 `/blog` 1440px（`headerCenterOffsetPx: 0`、`Inter Variable` 已加载）全部通过，刷新后的 `compare-06-mobile.png` 视觉无溢出。
- **F3 Closed**：`zh.json` 统一为 `专职 AI 同事`，并移除双语未使用的 `localDisclosure` 键。
- **边界核对**：严格遵循用户「其他我没说的东西不用改」，未改动域名/GitHub 下载源、公证说明、首屏封面、双视频结构、页脚链接与滚动容器。
