# bugfix-884: 前端发版后旧标签页懒加载 chunk 失效自动刷新与路由错误兜底

## Relations

- Related: `bugfix-704-agent-pages-performance`, `bugfix-842-safari-chat-browser-hint`

## 原始报告

- 用户原话（2026-12-07，生产 `v2.5.3` 发版后访问 `https://im.nanoim.win/chat`）：
  - 「怎么就直接报错了」
  - 附件截图：`/Users/czj/.t3/userdata/attachments/0740cd3d-cbae-4e6a-807d-cf10deb1134a-ca7d2c82-de86-42f0-9768-fef016b86a5f.png`（页面显示 React Router 默认错误页：`Unexpected Application Error! / Failed to fetch dynamically imported module: https://im.nanoim.win/assets/chat-workspace-page-C3E8Ube-.js / TypeError: Failed to fetch dynamically imported module ... / Hey developer 👋 You can provide a way better UX than this when your app throws errors by providing your own ErrorBoundary or errorElement prop on your route.`）
- 用户确认立项原话：
  - 「立刻立一个」
- Agent 路径解读：本次问题定位清晰、影响面收敛在前端模块懒加载恢复与路由错误边界，采用 **Bugfix lite**；Web 与 macOS/Windows Desktop 主窗口 WebView 共享 `src/IM/frontend`，iOS（原生 SwiftUI）与 Node 无前端懒加载 chunk（实施 PR 中附 `Platform-Parity-Exempt` 说明）。

## 现象 / 复现

### 生产现场复现（2026-12-07，`v2.5.2` → `v2.5.3` / `64c70a1b4`）

1. 用户浏览器在升级前已打开 `https://im.nanoim.win/`（内存运行 `v2.5.2` 入口脚本，引用旧哈希 chunk `assets/chat-workspace-page-C3E8Ube-.js`）。
2. 生产服务切换至 `v2.5.3` 并重新构建 `src/IM/frontend/dist` 后，真实聊天页 chunk 已更新为 `assets/chat-workspace-page-D7B_7Vxe.js`（线上实测 `GET /chat` 返回 `200` + `cache-control: private, no-store` 且指向新版 `assets/index-CsIqkB6e.js`，新 chunk 返回 `200`，旧 chunk `C3E8Ube-.js` 返回 `404`）。
3. 用户在旧标签页内切到 `/chat` 路由时，动态 `import()` 请求旧 chunk 失败并抛出 `TypeError: Failed to fetch dynamically imported module`，界面直接摔出 React Router 默认开发报错页（`Hey developer 👋`），必须手动 `Cmd+R` 刷新页面才恢复。

### 目标体验与验收边界

- **发版后旧标签页无感自愈**：当已打开的旧标签页在发版后触发任意懒加载路由（`/chat`、`/chat/:conversationId`、`/tasks`、`/tasks/:graphId`、`/settings/models`、`/onboarding`）或聊天区懒加载组件（`InteractiveCard`）加载旧哈希 chunk 失败（含 Vite preload 错误或动态模块加载错误）时，前端保留当前 URL（含路径、query、hash）并自动执行一次整页刷新，加载最新入口与新版本 chunk 后直接进入目标页面。
- **防无限刷新循环与友好错误兜底**：对同一目标/短窗口内的陈旧 chunk 故障最多自动刷新一次；若因真实离线、网络持续中断或二次仍失败，或遇到其他未捕获的路由渲染异常，页面展示符合当前界面语言（中/英）的用户友好错误提示及明确恢复动作（如“刷新页面”与返回安全入口），绝不向用户展示 React Router 默认的 `Hey developer 👋` 开发者报错页。
- **老旧浏览器提示不受影响**：当 `/chat` 命中不支持正则 lookbehind 的老旧浏览器 `SyntaxError` 时，继续展示既有浏览器版本过低提示（含移动端返回聊天列表入口），不被自动刷新或通用错误页吞掉。

## 根因

### 直接原因与代码位置

1. **缺少陈旧 chunk 失效的自动恢复机制**：
   - `src/IM/frontend/src/app/router.tsx`（L29-32）通过 `React.lazy(() => import(...))` 拆分了 `ModelsPage`、`OnboardingPage`、`TaskGraphsPage`、`ChatWorkspacePage` 四个路由，`src/IM/frontend/src/features/chat/components/message-pane.tsx`（L118）通过 `React.lazy` 拆分了 `InteractiveCard`。
   - `src/IM/frontend/src/main.tsx` 未监听 Vite 提供的 `vite:preloadError` 事件，且上述 `React.lazy` 动态导入均未包装陈旧 chunk 失败后的防循环单次重载逻辑。发版替换 `dist/assets/` 文件哈希后，升级前已打开的旧标签页第一次访问尚未下载过的懒加载 chunk 必然 404 抛错。
2. **路由错误边界缺口导致暴露默认开发页**：
   - `src/IM/frontend/src/app/router.tsx` 仅在 `/chat` 与 `/chat/:conversationId` 上设置了 `errorElement: <ChatRouteError />`。
   - `ChatRouteError`（L43-59）仅处理老旧浏览器缺少正则 lookbehind 的 `SyntaxError`，其余全部错误直接 `throw error` 向上冒泡；根路由及其他懒加载路由均未配置 `errorElement`，导致任何未预期异常（包括 chunk 404）直接落入 React Router 内置的 `Unexpected Application Error! / Hey developer 👋` 页面。

### 原始设计意图与必须保住的不变量

- **按路由拆包意图（`bugfix-704-agent-pages-performance`，commit `2f6dded9d`）**：将聊天工作台、任务图、模型配置与引导页改为 `React.lazy()`，避免登录页和 Agent 管理页下载重型聊天编辑器与任务图渲染器，缩短页面首屏加载耗时。
  - **不变量 1**：修复必须保持上述 4 个路由及 `InteractiveCard` 的代码分割与按需懒加载，绝不能通过改回同步静态 `import` 来回避问题。
- **老旧浏览器降级提示意图（`bugfix-842-safari-chat-browser-hint`，commit `7fb0460fc`，`docs/specs/im/web-chat-ux.md`）**：在不支持正则 lookbehind 的老旧浏览器打开聊天时，给出当前界面语言的升级浏览器引导。
  - **不变量 2**：必须完整保留 `ChatRouteError` 对 lookbehind `SyntaxError` 的识别与既有中英文文案及移动端返回链接，不能将其误判为 chunk 失效触发刷新，也不能被根路由兜底页覆盖。
- **防死循环与上下文保持**：
  - **不变量 3**：自动刷新必须有明确的防循环护栏（单次尝试标记 + 成功恢复后清理/窗口过期），真实断网或持续异常时稳定停在友好错误页并允许用户手动重试；自动刷新保持原有完整 URL（path/query/hash）不丢状态路由。
- **跨端共享边界**：
  - **不变量 4**：Web 与 macOS/Windows Desktop 主窗口 WebView 共享 `src/IM/frontend`，新增兜底 UI 须提供完整中英文 i18n 文案，且不破坏 `RequireAuth` 鉴权跳转与 `DesktopRouteAttentionLayout` 未保存表单提醒。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 代码与体验组合审查 | 1. 懒加载拆包（4 个路由 + `InteractiveCard`）与老旧浏览器 lookbehind 提示不变量是否完整保住？<br>2. `vite:preloadError` 与 `lazy()` 失败的单次自动重载是否正确防循环、保留 URL 且不误吞普通业务异常？<br>3. 根路由错误兜底页中英文文案、恢复按钮及视觉层次是否清晰友好且不暴露 `Hey developer`？<br>4. 多端说明是否准确覆盖 Web/Desktop WebView 共享与 iOS/Node 豁免？ | `change-code-review` + `frontend-experience-review` | 前端单元/集成测试（模拟 `vite:preloadError`、chunk 动态导入首次失败自动刷新、二次失败防循环渲染兜底页、普通渲染错误渲染兜底页、lookbehind `SyntaxError` 保持既有提示）+ `npm --prefix src/IM/frontend run build` 核对拆包产物仍独立存在 |

## 修复

- 提交：`d519f24d9`（`fix(frontend): auto-reload once on stale chunks and add localized route error boundary`）。
- 新增 [lazy-chunk-recovery.ts](../../../src/IM/frontend/src/app/lazy-chunk-recovery.ts)：
  - 提供跨浏览器陈旧 chunk / 预加载失败识别（`isStaleChunkError`），显式排除老旧浏览器 lookbehind `SyntaxError`（`isLegacyBrowserLookbehindError`）；
  - 提供基于 `sessionStorage` + 30 秒时间窗的同 URL 单次自动重载护栏（`attemptStaleChunkReload` / `clearStaleChunkReloadMark`），storage 不可用时安全降级不循环；
  - 提供 `installVitePreloadErrorRecovery`（在 `src/IM/frontend/src/main.tsx` 入口注册，捕获 `vite:preloadError` 并在触发自动重载时 `preventDefault()`）与 `lazyWithChunkRecovery`（包裹 `router.tsx` 的 4 个懒加载路由与 `message-pane.tsx` 的 `InteractiveCard`，保持原动态 `import()` 代码分割不变）。
- 新增 [route-error-fallback.tsx](../../../src/IM/frontend/src/app/route-error-fallback.tsx) 并接入 [router.tsx](../../../src/IM/frontend/src/app/router.tsx)：
  - 为根路由（`DesktopRouteAttentionLayout`）和 `<App />` 登录后子路由外层配置 `errorElement: <AppRouteError />`，并在 `ChatRouteError` 非 lookbehind 错误时渲染 `<AppRouteError />`（保留侧栏导航壳）；
  - 在 `zh.json` / `en.json` 中补齐 `app.routeError.*` 中英文文案，区分资源更新失败与通用页面异常，提供「刷新页面」和「返回聊天」操作，彻底消除 React Router 默认的 `Hey developer 👋` 错误页。

## 验证

- **修前复现（红测）**：在 `src/IM/frontend/src/app/router.test.tsx` 新增模拟 `/chat` 抛出 `TypeError: Failed to fetch dynamically imported module: https://im.nanoim.win/assets/chat-workspace-page-C3E8Ube-.js` 的用例，修复前失败（未渲染 `role="alert"` 友好兜底页，冒泡至默认错误页）。
- **修后单测与回归**：
  - `npm --prefix src/IM/frontend test -- src/app/ src/i18n/`：6 个测试文件 **36/36** 全绿（含 `lazy-chunk-recovery.test.tsx` 6/6 与 `router.test.tsx` 12/12，覆盖首次 chunk 失败自动重载、30 秒窗内二次失败阻断循环并渲染兜底页、加载成功后清除标记、`vite:preloadError` 拦截与清理、storage 不可用安全降级、老旧浏览器 lookbehind 专属提示不变量、中英文兜底文案及未匹配路由根兜底）。
- **构建拆包不变量验证**：
  - `npm --prefix src/IM/frontend run build`（`tsc -b && vite build`）通过，实核 `dist/assets/` 仍独立产出 `chat-workspace-page-*.js`、`task-graphs-page-*.js`、`models-page-*.js`、`onboarding-page-*.js` 与 `interactive-card-*.js` 五组懒加载拆包。
- **文档与平台一致性**：
  - `python3 scripts/docs_check.py` 通过（246 maintained Markdown sources, 75 required routes）。
  - Web 与 macOS/Windows Desktop 主窗口 WebView 共享 `src/IM/frontend`；iOS（原生 SwiftUI）与 Node CLI 无前端懒加载 chunk，PR 声明 `Platform-Parity-Exempt`。
