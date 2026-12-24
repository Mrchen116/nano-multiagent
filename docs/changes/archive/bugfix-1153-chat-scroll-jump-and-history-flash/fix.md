# bugfix-1153: 修复主聊与话题连续滚动跳动、底部自发上跳、图片卡片异步展开漂移及本地历史闪断重挂

## Relations

- Related: `src/IM/frontend/src/styles/global.css`、`src/IM/frontend/src/features/chat/desktop-history-view.tsx`、`src/IM/frontend/src/features/chat/components/message-scroll-geometry.ts`、`src/IM/frontend/src/features/chat/components/use-message-scroll.ts`、`src/IM/frontend/src/features/chat/components/thread-column.tsx`、`src/IM/frontend/src/features/chat/components/message-image.tsx`
- Related archived unit: `docs/changes/archive/bugfix-1079-chat-scroll-to-bottom-bounce/`（`#868` 已修复主聊回到底部点击弹回，保留了 `.chat-bubble` 的 `content-visibility: auto`，未覆盖本次 WKWebView 单帧塌陷、浏览态异步媒体/卡片锚定缺失与 Desktop 本地历史闪断重挂）
- Independent from: `docs/changes/feat-1144-unread-anchor-and-thread-title/`（首次未读定位与分隔线需求独立推进，本单不混入任何长回复首条未读新行为）

## 原始报告

> J（2026-12-24，macOS Crewden v2.13.0，右侧话题）：「我在本会话就出现一直跳来跳去，烦死人」
>
> J（2026-12-24，macOS Crewden v2.13.0，主聊天，附现场对比图 `.nano-downloads/a_4575c8-image.jpg` 底部与 `.nano-downloads/a_189bfb-image.png` 上跳后）：「快吐了，原本是到底部，他自己又跳到上面。赶紧解决」
>
> J（2026-12-24，补充主动滚动症状）：「而且我上下滚的时候，也是不连续的，一直跳」
>
> J（2026-12-24，明确核心体验与图片/卡片怀疑）：「我感觉你没理解核心问题，问题是我滚动，他应该连续的滚动，而不是跳来跳去，自己跳，我都不知道咋读。可能也是图片or卡片加载问题？」

- 现场截图证据（仅本地参考，不随仓提交）：
  - `a_4575c8-image.jpg`（上跳前）：macOS Crewden 主聊「禅」贴在底部，底端是一条 15:39 用户发出的高图消息（含 6 条话题回复摘要），气泡高度超过视口。
  - `a_189bfb-image.png`（上跳后）：视口自行上跳回 14:12 旧消息，底部仅露 15:39 气泡顶部，底部输入框出现紫色聚焦框与光标。

## 现象 / 复现

在隔离环境使用真实 `src/IM/frontend` 与 Playwright **WebKit（`webkit-2287`，与 macOS Crewden `WKWebView` 同引擎）** 及 **Chromium（`chromium-1223`）** 实测，100% 复现全部现场症状（`v2.13.0` 与最新 `origin/develop @ 79443b452` 均存在），并区分「加载中」与「已加载后」图片/卡片证据：

1. **图/卡片/文字混排下的主动连续双向滚动（加载中与已加载后均发生剧烈跳段）**：
   - 构建 55 条主聊消息（15 条 Desktop 本地留存旧历史 + 40 条在线消息，混排 5 张 460–620px 栅格图片、2 张 ChoiceGroup 交互卡片、1 张 `HtmlView(765px)` 卡片与 3 张 Task 卡片），从底部连续 18 格向上（每格 `-240px`）再连续向下/向上各 18 格，逐格记录视口中线锚点消息的真实像素位移与滚后 280ms 漂移：
   - **加载中上滚（`cold_loading_up`）**：18 格中 **17 格发生 >25px 跳段**，最大单步跳变误差 **`1401px`**、滚后漂移 **`1590px`**。拆分验证确认存在三层叠加：
     - ① Desktop 本地历史闪断重挂（`localRows: 15 -> 0 -> 15`，单次 `±1590px`）；
     - ② **加载中的图片异步展开**（仅修复 ① 与 `content-visibility` 后复测，未加载的 `PrivateMessageImage` 滚入顶缘后从 `71px` 占位展开到 `457px`，因 WebKit 无原生 `overflow-anchor` 且 `71px -> 0px -> 457px` 两段变化与 `pendingProgrammaticScroll` 竞态，导致正在阅读的锚点消息被向下推走 `+386px` / `+457px`，单格 `-240px` 实际跳 `626px`–`697px`）；
     - ③ `content-visibility: auto` 高度估算跳变。
   - **已加载完成后连续双向滚动（`warm_loaded_down` / `warm_loaded_up` / `warm_loaded_down_2`，全部 5 张图与卡片均已加载完毕、`imgs: 5->5`、`localRows: 15` 未变）**：
     - 仍然发生 **11 次 >25px 跳段**，单格最大跳变误差 **`557px`**（预期 `±240px`，实际跳 `±797px`），滚后自发漂移 `129px`。根因确认为 `.chat-bubble` 上的 `content-visibility: auto; contain-intrinsic-size: auto 96px` 反复折叠/重展开已加载的高图和 `HtmlView` 卡片气泡；移除该 CSS 后，已加载后的图片/卡片本身不再产生任何尺寸抖动或重挂载。
   - **已加载完成的交互/任务卡片单独核验**：`InteractiveCard` 与 `MessageTaskCards` 加载完成后，在移除 `content-visibility: auto` 且不触发 `DesktopHistoryPage` 闪断的前提下，连续双向滚动中未出现额外跳动；加载中若在视口上方异步长高，由统一的 `ResizeObserver` 浏览态锚点补偿统一吸收。
2. **主聊到底停在高气泡上，离开气泡/点击输入框后自己上跳（与两张现场截图逐像素吻合）**：
   - 末条 `m_65` 为高图+话题摘要气泡（`803px`，视口 `677px`，初始贴底 `st=5815, sh=6492, dist=0`）。鼠标移过 `m_65` 向下点击底部输入框（零滚轮操作）：`:hover` 解除瞬间，WebKit 单帧内将 `scrollHeight` 从 `6492` 塌陷至 `5785`（`-707px`），把 `scrollTop` 向上钳位至 `5108`（跳至上方 3 条消息 `m_62`）；17ms 后 `scrollHeight` 恢复 `6492`，但 `scrollTop` 留在 `5108`（`dist=707px`），底部仅露 `m_65` 顶部。
3. **Desktop 客户端侧边话题本地历史闪断重挂导致反复来回跳动**：
   - 34 条回复话题（19 条本地旧回复 + 15 条在线回复）中，上翻触发 `useCaptureDesktopText -> session.seen()` 后，`localRows` 反复闪断 `19 -> 0 -> 19`（`scrollHeight: 7812 -> 4253 -> 7812`，`±3559px`），在 WebKit 中每次上翻都被钳位并拉回底部 `m_r31`。
4. **视口停在高气泡内部时历史回拉锚点回退首行**：
   - 当 `scrollTop` 落入底部高消息内部（`candidate.offsetTop < scrollTop`），`historyAnchorAt` 循环未命中而回退选中列表首行 `nodes[0]`，旧历史加载后把视口拉到列表最顶。

## 根因

1. **`global.css` 在 `.chat-bubble` 上使用带 `:not(:hover):not(:focus-within)` 门控的 `content-visibility: auto; contain-intrinsic-size: auto 96px`**：
   - WebKit / macOS `WKWebView` 中，鼠标离开或焦点移出可见高气泡时，`:not(:hover)` 重新命中使 `content-visibility` 从 `visible` 切回 `auto`，WebKit 在重新计算相交前先单帧塌陷到 `96px` 并强制向上钳位 `scrollTop`，下一帧恢复真实高度后 `scrollTop` 不恢复，直接造成「到底点输入框自己上跳」；同时连续上下滚轮时在 `96px` 与真实高度间反复切换导致最高 `557px` 的连续跳段。
2. **`useDesktopHistoryPage`（`desktop-history-view.tsx`）将 `scope.message_ids` 纳入 `queryKey` 且 `gcTime: 0`、无同域 in-flight 缓存**：
   - 滚动或获焦触发 `session.seen()` 写入新已读消息后，`scope.message_ids` 变化导致 TanStack Query 切换 key 并立即返回 `undefined`，使 `readingTimeline` 卸载再重挂上方全部本地历史行（主聊 `±1590px`、话题 `±3559px`）。
3. **浏览态（`browsing`）缺少针对 WebKit 的视口上方异步媒体/卡片展开锚点补偿，且图片懒加载无预取边距 + `pendingProgrammaticScroll` 覆盖了解码前后的锚点**：
   - WebKit / macOS `WKWebView` 不支持 CSS `overflow-anchor`。`PrivateMessageImage` 仅在进入 0px 视口顶缘时才开始拉取并从 `71px` 占位经 `0px` 过渡到真实高度（如 `457px`）；原 `useMessageScroll` 的 `ResizeObserver` 只在 `following` 态贴底，对 `browsing` 态视口上方图片/卡片增高无补偿，且 `ThreadColumn` 无 `ResizeObserver`；同时程序性滚动后的异步 `scroll` 事件在 `el.scrollHeight !== pending.scrollHeight` 时直接覆盖了 `browsingAnchor`，漏掉第二帧解码展开的补偿。
4. **`historyAnchorAt` / `restoredScrollTop`（`message-scroll-geometry.ts`）未处理高消息行内滚动偏移**：
   - 仅检查 `candidate.offsetTop >= scrollTop`，未命中时回退 `nodes[0]`，且丢弃 `scrollTop - anchor.offsetTop`。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| M1-fix | 移除 `.chat-bubble` 的 `content-visibility: auto`、`useDesktopHistoryPage` 同域防闪断缓存（含退出/切换/清理/单条遗忘/错误清缓存零残留校验）、主聊与话题浏览态 `ResizeObserver` 视口中线锚点补偿及 `pendingProgrammaticScroll` 解码竞态保护、水平重排与纵向锚点协同、图片 `.chat-pane-messages` 600px 预取边距与 `historyAnchorAt` 高行行内偏移修复，是否在 WebKit/Chromium 混排连续双向滚动（加载中+已加载后）与 Vitest 下彻底消除跳段/倒退/自跳且无回归 | change-code-review | 隔离环境真实前端 Playwright WebKit & Chromium 修前/修后定量对比（含图文卡片混排 144 步连续双向滚动、底部点输入框、话题本地历史）、10 文件 321/321 Vitest 全绿、`tsc -b` 与 `vite build` 全绿、独立只读代码审查 |

**关键旅程录屏**: 不录：聚焦聊天滚动锚定、CSS 布局稳定性、异步图/卡加载锚点补偿与 Desktop 本地历史防闪断缺陷修复，无新增页面或交互流设计；改以真实 WebKit/Chromium 逐格位移/漂移定量对比与单元/集成测试作为核心验收证据。

## 修复

1. **移除 `.chat-bubble` 的 `content-visibility: auto`（`src/IM/frontend/src/styles/global.css`）**：
   - 删除 `.chat-bubble:not([data-streaming="true"]):not(:focus-within):not(:hover)` 下的 `content-visibility: auto; contain-intrinsic-size: auto 96px;`，并保留注释说明 WebKit / WKWebView 单帧 96px 塌陷与连续滚动跳段约束。
2. **`useDesktopHistoryPage` 同域防闪断缓存与同步裁剪（`src/IM/frontend/src/features/chat/desktop-history-view.tsx`）**：
   - 在 `useDesktopHistoryPage` 内维护按 `(session, origin, userId, generation, id, root)` 严格隔离的 `lastLoadedRef`。当同域内仅 `scope.message_ids` 变化触发新 `session.read()` 仍在途（`result.isFetching`）时，继续返回按最新 `scope.message_ids` 同步过滤后的留存行，避免本地历史行卸载/重挂；任何账号、会话实例、源、代际、会话、话题切换、显式 `invalidate`（`available === false`）或非在途的错误/`null` 落盘均立即清空缓存返回 `null`，单条淘汰/遗忘同步裁除，零跨会话或失败后复活残留。
3. **浏览态视口中线锚点补偿与图片提前预取（`message-scroll-geometry.ts`、`use-message-scroll.ts`、`thread-column.tsx`、`message-image.tsx`）**：
   - 在 `message-scroll-geometry.ts` 新增 `captureViewportReadingAnchor` 与 `viewportReadingAnchorDelta`，跟踪视口垂直中线最近的可见消息及其相对视口顶部偏移。
   - 在 `use-message-scroll.ts`（含 `isHistoryContext` 浏览态）与 `thread-column.tsx` 的 `ResizeObserver` 中，当处于浏览态且垂直 `scrollHeight` 变化、水平 `clientWidth` 未变时，按锚点位移 `delta` 同步补偿 `scrollTop`；发生水平宽度变化时刷新基线宽度与锚点但不抢写 `scrollTop`（由 `useReflowReadingAnchor` 通过共享 `writeScrollTop`/`writeThreadScrollTop` 负责水平重排，后续纵向高度变化保持生效）；Chromium 已有原生 `overflow-anchor` 时 `delta === 0` 自动无操作，避免双重补偿。
   - 在 `use-message-scroll.ts` 与 `thread-column.tsx` 的 `pendingProgrammaticScroll` 处理分支中，当异步 `scroll` 到达期间 `scrollHeight` 发生变化（如图片 `71px -> 0px -> 457px` 解码两帧竞态）时，先按已有 `browsingAnchor` 补齐位移，不再把未补偿的位移写入几何基线；`ThreadColumn` 的 `loadOlder` 锚点恢复与贴底写入均统一走 `writeThreadScrollTop`。
   - 在 `message-image.tsx` 的 `PrivateMessageImage` 中为 `IntersectionObserver` 指定 `{ root: placeholder.current.closest(".chat-pane-messages"), rootMargin: "600px 0px" }`，使 600px 提前预取在 `.chat-pane-messages` 滚动容器内真实生效。
4. **修复高消息行内历史锚点（`message-scroll-geometry.ts`）**：
   - `historyAnchorAt` 改为匹配首个 `offsetTop + offsetHeight > scrollTop` 的行（jsdom `offsetHeight === 0` 场景保持兼容并在全部 `offsetTop < scrollTop` 时回退最后已定位行而非 `nodes[0]`），保存 `offsetWithinAnchor = scrollTop - resolved.offsetTop` 并在 `restoredScrollTop` 中还原 `row.offsetTop + anchor.offsetWithinAnchor`。
5. **回归测试（`message-scroll-geometry.test.tsx`、`scroll-anchoring-regression.test.tsx`）**：
   - 覆盖高底消息行内历史锚点与回退最后定位行、视口中线浏览锚点与漂移计算、`.chat-bubble` 禁用 `content-visibility: auto` CSS 守卫、`useDesktopHistoryPage` 连续在途防闪断 + 宿主淘汰同步裁剪 + 错误清缓存不复活 + `invalidate` 与跨会话/跨话题隔离、主聊与话题的 `ResizeObserver` 浏览态补偿 + 两帧解码竞态 + 水平重排后纵向补偿持续生效、以及 `PrivateMessageImage` 的 `root`/`rootMargin` 预取配置。

## 验证

- **真实前端 Playwright WebKit（`webkit-2287`）& Chromium（`chromium-1223`）修前修后实测**：
  1. **图/卡片/文字混排连续双向滚动（55 条消息，含 5 张 460–620px 图片、2 张 ChoiceGroup、1 张 `HtmlView(765px)`、3 张 Task 卡、15 条 Desktop 本地历史，每轮 18 格 `±240px` 连续滚动）**：
     - **WebKit 修前**：
       - 加载中上滚（`cold_loading_up`）：17/18 格发生跳段，最大单步跳变误差 `1401px`，最大滚后漂移 `1590px`；
       - 已加载后下/上/再下滚（`warm_loaded_*`）：共 11 格发生跳段，最大单步跳变误差 `557px`（单格 `±240px` 跳 `±797px`），滚后漂移 `129px`。
     - **WebKit 修后**：
       - 加载中上滚（`cold_loading_up`）：**最大跳变误差 `0px`、最大滚后漂移 `0px`、跳段 `0` 次、倒退 `0` 次**；
       - 已加载后下/上/再下滚（3 轮共 54 格）：**全部 `maxJumpError = 0px`、`maxAbsSettleDrift = 0px`、`bigJumpCount = 0`、`reversalCount = 0`**。
     - **Chromium 修后**：4 轮共 72 格全部 **`maxJumpError = 0px`、`maxAbsSettleDrift = 0px`、`bigJumpCount = 0`、`reversalCount = 0`**（无双重补偿）。
  2. **主聊底部停在高图消息上移出鼠标并点击输入框（`a_4575c8-image.jpg` → `a_189bfb-image.png` 现场复现）**：
     - **WebKit 修前**：点击输入框后 `scrollTop` 自发上跳 `-707px`（`5815 -> 5108`，从 `m_65` 跳回上方 3 条 `m_62`，`dist: 707px`）。
     - **WebKit 修后**：无论是否开启 Desktop 本地历史，点击输入框前后 `scrollTop` 均为 `0px` 跳动（`8242 -> 8242` / `10872 -> 10872`），稳定停留在 `m_65`。
  3. **Desktop 侧边话题（34 条回复，19 条本地旧回复 + 15 条在线回复）上翻实测**：
     - **WebKit / Chromium 修前**：上翻触发 `session.seen()` 时 `localRows` 反复 `19 -> 0 -> 19`（`scrollHeight` `±3559px`），WebKit 中被反复拉回底部 `m_r31`。
     - **WebKit / Chromium 修后**：`localRows` 全程恒为 `19`、`scrollHeight` 恒为 `7387`，连续上翻精确按 `-600px` 递进（`6118 -> 5518 -> 4918 -> 4318`），零回拉。
- **前端 Vitest 回归套件（10 文件，321/321 全部通过）**：
  - `scroll-anchoring-regression.test.tsx`、`message-scroll-geometry.test.tsx`、`message-pane.test.tsx`、`message-image.test.tsx`、`desktop-read-history.test.tsx`、`desktop-history-recovery.test.tsx`、`draft-sidebar-scroll-fixes.test.tsx`、`sidebar-nav-and-scroll.test.tsx`、`chat-workspace.integration.test.tsx`、`chat-source-navigation.test.tsx` 全部通过。
- **TypeScript 与生产构建**：
  - `src/IM/frontend` 下 `./node_modules/.bin/tsc -b --pretty false` 零错误通过；
  - `./node_modules/.bin/vite build` 2,945 模块构建成功（`dist/` 未提交）。
- **代码格式与体积检查**：
  - `git diff --check` 通过；所有改动/新增文件满足仓库行数约束。
