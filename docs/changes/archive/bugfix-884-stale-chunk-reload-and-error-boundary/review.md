# bugfix-884: Review

## 范围与版本

- 本次问题与需求/设计位置：[fix.md](fix.md)（Bugfix lite，单里程碑 `M1-fix`）
- 实际 `executed_base` / `validated_at`：`64c70a1b4704d134794924ac29c5dba102a37944` / `53f1aa4e340ddc1f597082476936e370de0873a9`（Round 1 `pre_fix_head`: `bced4208948b36988a301f9a3c8fd069680f7e6a`）
- 最终 `effective_base` / `effective_through` 与保留依据：`origin/develop` 未推进（仍为 `64c70a1b4704d134794924ac29c5dba102a37944`），后续仅新增归档与 `review.md` 文档提交，无代码或测试 delta，沿用 `53f1aa4e340ddc1f597082476936e370de0873a9` 独立复审通过结论。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 1. 4 个懒加载路由与 `InteractiveCard` 拆包及 `bugfix-842` lookbehind 不变量 | `change-code-review` · 独立子代理 `e020f721` · `full`（R1 `bced42089`，R2 `53f1aa4e3` `retained`） | `pass` | `router.tsx:31-34`、`message-pane.tsx:120` 保留静态可分析 `() => import(...)`；实核 `dist/assets/` 仍独立产出 5 组拆包文件；`ChatRouteError` 与 `isLegacyBrowserLookbehindError` 完整保留 lookbehind 提示不变量，3 条回归用例通过。 |
| 2. `vite:preloadError` 与 `lazyWithChunkRecovery` 单次重载护栏、防死循环与 URL 保留 | `change-code-review` · 独立子代理 `e020f721` · `closure`（R2 `53f1aa4e3`） | `pass` | Round 1 发现的嵌套懒加载死循环（`BLOCKING-1`）与 Vite 7 `__vitePreload` + `preventDefault()` 冲突（`BLOCKING-2`）及手动刷新双次重载（`WARNING-1`）已全部修复并独立复跑 `lazy-chunk-recovery.test.tsx`（6/6）与 `router.test.tsx`（14/14）关闭。 |
| 3. 根路由与内层路由错误兜底页文案、恢复动作、导航壳保留与视觉体验 | `frontend-experience-review` · 独立子代理 `e020f721` · `closure`（R2 `53f1aa4e3`） | `pass`（代码/文案/DOM/CSS）；`inconclusive`（真实浏览器视觉截图） | `AppRouteError` 按登录态与路径自适应「返回聊天」/「返回首页」/仅刷新文案，技术详情收进默认闭合 `<details>`，不暴露 `Hey developer`；内层路由报错保留 `AppShell`，中英文 `app.routeError.*` 对称，样式类已编译进 `dist/assets/index-*.css`。限制：未启动真实浏览器采集桌面（1280px）与移动（390px）实景截图。 |
| 4. 多端影响面声明与本地/CI 门禁、测试覆盖 | `change-code-review` · 独立子代理 `e020f721` · `closure`（R2 `53f1aa4e3`） | `pass` | `fix.md` 与提交说明含规范 `Platform-Parity-Exempt:` 声明；独立复跑 `npm test -- src/app/ src/i18n/`（38/38）、`scripts/docs_check.py`、`scripts/check_platform_parity.py` 全部通过。 |

## Findings 与关闭

### `F1`（`BLOCKING` · `CONFIRMED` · `closed`）
- **位置**：`src/IM/frontend/src/app/lazy-chunk-recovery.ts:233-237`（Round 1 `bced42089`）
- **问题与影响**：`lazyWithChunkRecovery` 在单个懒加载模块加载成功后清除 `sessionStorage` 护栏，当外层 `ChatWorkspacePage` 成功而嵌套 `InteractiveCard` 持续失败时会形成无限重载死循环。
- **修复与关闭**：`53f1aa4e3` 移除成功路径清护栏逻辑，改由 30 秒 TTL + 模块级 `reloadInFlight` 守卫，并在 `lazy-chunk-recovery.test.tsx` 新增嵌套懒加载防循环测试；独立审查者 `e020f721` 在 Round 2 复核确认 `closed`。

### `F2`（`BLOCKING` · `CONFIRMED` · `closed`）
- **位置**：`src/IM/frontend/src/app/lazy-chunk-recovery.ts:200-214, 233-253`（Round 1 `bced42089`）
- **问题与影响**：`vite:preloadError` 调用 `event.preventDefault()` 导致 Vite 7 `__vitePreload` 在 JS 失败时 resolve 为 `undefined`（触发 `.then(m => ({ default: m.Export }))` 抛出 `Cannot read properties of undefined` 并在重载前闪现报错页），在 CSS 失败时继续发起冗余 JS 请求。
- **修复与关闭**：`53f1aa4e3` 移除 `event.preventDefault()` 并引入模块级 `reloadInFlight`，让 Vite 立即中止冗余请求并抛原始错，由 `lazyWithChunkRecovery` 检测 `isStaleChunkReloadInFlight()` 保持 Suspense pending；新增 Vite 7 `__vitePreload` JS/CSS 404 仿真测试；独立审查者 `e020f721` 复核确认 `closed`。

### `F3`（`WARNING` · `CONFIRMED` · `closed`）
- **位置**：`src/IM/frontend/src/app/route-error-fallback.tsx:39-46`（Round 1 `bced42089`）
- **问题与影响**：点击「刷新页面」先删除护栏再重载，在持续故障下会触发一次点击引发双次重载。
- **修复与关闭**：`53f1aa4e3` 改为调用 `recordStaleChunkReloadMark()` 刷新当前 URL 护栏时间戳，并补单测验证；独立审查者 `e020f721` 复核确认 `closed`。

### `F4`（`WARNING` · `CONFIRMED` · `closed`）
- **位置**：`src/IM/frontend/src/app/route-error-fallback.tsx`、`src/IM/frontend/src/i18n/{zh,en}.json`（Round 1 `bced42089`）
- **问题与影响**：未登录场景仍展示「返回聊天」、`/chat` 无返回按钮但文案仍提「或返回聊天重试」、中文界面裸露英文 `error.message` / `404 Not Found`。
- **修复与关闭**：`53f1aa4e3` 按登录态与路径自适应次按钮及 3 套精确文案（`descriptionReloadOnly` / `descriptionWithChats` / `descriptionWithHome`），并将技术错误收进默认闭合 `<details>`；独立审查者 `e020f721` 复核确认 `closed`。

### `F5`（`WARNING` · `CONFIRMED` · `closed`）
- **位置**：`fix.md`、前端测试与 `i18n.test.ts`（Round 1 `bced42089`）
- **问题与影响**：`scripts/check_platform_parity.py` 缺少规范 `Platform-Parity-Exempt:` 行导致失败，单测缺少关键集成与 `app` i18n 对称性断言。
- **修复与关闭**：`53f1aa4e3` 补齐规范豁免行与 `src/ios-interactive` 离线单包说明，并补全全部测试与 `i18n.test.ts` 校验，`check_platform_parity.py` 实跑 `exit 0`；独立审查者 `e020f721` 复核确认 `closed`。

当前无存活 `BLOCKING` 或 `WARNING` findings。审查者另记 2 条非阻断维护建议（`offline_cached` 登录态可与 `accessToken` 一并判断、`router.test.tsx` 恢复 `window.location` descriptor），不阻塞本次交付。

## 流程收口

- 重要目标和关键设计覆盖：已完成发版后陈旧 chunk 单次自动刷新自愈（含 Vite 7 `vite:preloadError` 与 `lazyWithChunkRecovery` 嵌套防死循环）、根路由与内层保壳中英文友好错误兜底，以及懒加载拆包与老旧浏览器 lookbehind 专属提示不变量保护。
- 开放问题 / pending / inconclusive：真实浏览器桌面（1280px）与移动（390px）实景视觉渲染未采集截图（`inconclusive`），代码、文案、DOM 结构与编译后 CSS 均已核验通过。
- 最终 delta 校对：Bugfix lite 无 canonical spec delta，仅归档 `fix.md` 与 `review.md`。
- 版本变化后保留 / 补验的判断与依据：`53f1aa4e3` 后仅新增 `review.md` 与 unit 归档移动，无代码变更，Round 2 独立审查 `pass` 结论有效保留。
- 测试资源回收结果：未启动临时后台服务；交付前清理本地未入仓 `src/IM/frontend/dist/` 构建产物。
- 交付范围与剩余事项：推送分支 `unit/bugfix-884-stale-chunk-reload-and-error-boundary` 并创建指向 `develop` 的 PR（不自动合并）；按仓库规则保留开发 worktree `/Users/czj/Repos/nano-multiagent/.worktrees/bugfix-884-stale-chunk-reload-and-error-boundary` 至 PR 合入后清理。
