# bugfix-1262 右侧内嵌浏览器子 WebView 在 Windows 上跑到主窗口左上角

> [PR #1052](https://github.com/Mrchen116/nano-multiagent/pull/1052) 原用 `bugfix-1252`，与先合入的 [PR #1046](https://github.com/Mrchen116/nano-multiagent/pull/1046) 同号。该侧栏修复现归档为 `bugfix-1262`，原分支和历史提交标题保留旧号。

## 原始报告

> 右侧内嵌浏览器跑到左上角（附截图：主窗口左上角区域被一个原生浏览器窗口覆盖，页面内容为 GitHub；右侧侧边栏仍显示原本的浏览器面板）。诊断意见指出这是「右侧内嵌浏览器」的 native 子 WebView 位置同步问题：
>
> - 右侧浏览器在 Windows 桌面端是独立的 WebView2 子窗口（child HWND），由前端测量 `.sidebar-browser-viewport` 的 `getBoundingClientRect()`，经 WebSocket 发给主进程，再调用 `wv.set_bounds(...)` 定位；
> - 存在几处会让它跑到 `x=0, y=0` 的缺口：布局未就绪时的 `{0,0,420,600}` 兜底坐标、bounds 同步消息在 WS 未 OPEN 时被丢但签名已缓存、`eventsClient` 通过 ref 传递且就绪后不补发、主进程 `WindowEvent::Moved/Resized` 没有兜底重算。

## 现象 / 复现

在 Windows Desktop 端使用右侧侧边栏内嵌浏览器：

1. 新建/切到一个空白浏览器 tab（`url` 为空，`runtimeState` 为 `live`/`empty`，页面显示「最近使用」空白页，**不渲染** `.sidebar-browser-viewport`），在地址栏输入网址回车；或
2. 在 `lazy_restore`（重启后保留的 tab）卡片上点「恢复页面」；或
3. 在 `crashed` / `error` 卡片上点「重试」。

表现：原生子 WebView 被创建/摆放在**主窗口左上角**（逻辑坐标 `{x:0, y:0, width:420, height:600}`），层级盖在主界面之上，且如果后续纠正 bounds 的消息恰好赶上侧栏 events WebSocket 正在连接/重连，被丢弃后不会重发，窗口就永久停在左上角。

可观察证据：`openDesktopSidebarBrowser` 请求里的 `bounds` 为 `{x:0,y:0,width:420,height:600}`（而不是侧栏 viewport 的真实矩形）；WebSocket `bounds` 帧在 `readyState !== OPEN` 时被 `sendJson` 丢弃但仍写入 `lastBoundsSig`。

## 根因

1. **兜底坐标就是左上角**：`sidebar-browser-view.tsx` 的 `measureViewportBounds()` 在 `viewportRef.current` 为空时直接返回 `{x:0,y:0,width:420,height:600}`，元素存在但暂时为 0 尺寸时也用 `r.width || 420`、`r.height || 600` 兜底。空白新标签页（`isBlank` 分支）和 `lazy_restore` / `crashed` / `error` 状态卡片都**不渲染**挂 `viewportRef` 的 `.sidebar-browser-viewport`；而 `openOrNavigateUrl()` 在调用 open API **之前**就先 `measureViewportBounds()`，于是这些入口量到的必然是占位坐标。Rust 端 `open_or_activate_tab` 直接按传入 bounds 创建/摆放子 WebView（`apps/desktop/src/sidebar_browser/mod.rs`）。
2. **bounds 消息被静默丢弃且仍缓存签名**：`desktop-sidebar-stream.ts` 的 `sendBounds()` 先 `lastBoundsSig.set(tabId, sig)` 再 `sendJson()`；`sendJson()` 在 `ws.readyState !== WebSocket.OPEN` 时直接 `return`（send 抛错也被吞掉）。一次丢失后同一 rect 之后再也不会发送；`ws.onopen` 也只补发 `sidebar_focus`，不补发 bounds。
3. **`eventsClient` 用 ref 传给子组件，就绪后不触发重渲染**：`desktop-sidebar-host-panel.tsx` 在 effect 中创建 client 后只写 `eventsClientRef.current`（没有 setState），`SidebarBrowserView` 拿到的 prop 仍是 `null`；且子组件 bounds 对齐 effect 的依赖里没有 `eventsClient`，client 稍后就绪也不会触发一次 sync。
4. **Windows 主进程没有 `Moved/Resized` 兜底**：`tray.rs` 的窗口事件里只有 `ScaleFactorChanged` 会调用 `resync_visible_bounds_for_scale_factor`，`Moved/Resized` 只更新窗口最小尺寸。这是次级兜底缺失，不是主因。

综合触发链：空白页/恢复/重试入口先用占位 bounds 建出子 WebView → 之后纠正 bounds 的消息赶上 WS 未就绪被丢且被签名缓存 → 位置永远停在左上角。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 独立代码审查 | 1. 空白页/恢复/重试路径下是否彻底去掉了 `{0,0,420,600}` 占位坐标，且在 viewport 真正有有效 rect 之前不会 open？ 2. 乐观 live 切换与失败回滚（blocked-internal-port / 无效 scheme / 普通错误）是否不破坏原有状态与竞态保护（navSeq / mountedRef / 快速连续提交）？ 3. WS 客户端「只在发送成功后缓存签名 + onopen 重放最新 bounds」是否消除丢消息后无法恢复，且保留既有 DPR/zoom 去重语义？ 4. `eventsClient` 改为 state 后所有消费点与 effect 依赖是否正确、无 stale closure？ 5. 新/改单测是否真的覆盖以上行为并修前失败、修后通过？ | `change-code-review` | 独立审查者核对 `f7074765e` 完整 diff 与上下文代码，复跑相关单测、`npm --prefix src/IM/frontend run build`、`scripts/check_source_size.py`。 |

**关键旅程录屏**: 不录：缺陷发生在 Windows Desktop 的原生子 WebView 定位（WebView2 child HWND），无真机窗口渲染环境可录；以单测与构建门禁作为验证证据。

## 修复

- `src/IM/frontend/src/features/chat/artifacts/sidebar-browser-view.tsx`
  - `measureViewportBounds()` 改为返回 `SidebarViewportBounds | null`：viewport 不存在或 `width/height <= 0` 时返回 `null`，删除 `{0,0,420,600}` / `r.width || 420` 占位兜底。
  - 新增 `waitForViewportBounds()`：viewport 尚未挂载时用 rAF 等待有效 rect（1500ms 超时，卸载即停止）。
  - `openOrNavigateUrl()`：`shouldOpen` 路径先把 tab 切到 live/loading（`applyLiveTabState()`，空白页/恢复卡片才会渲染 viewport），再测量或等待有效 rect；仍拿不到时抛可重试错误，绝不带占位坐标调 open。blocked-internal-port / invalid_scheme 拒绝时回滚乐观 live 状态到切换前的源状态；成功后用 `syncBoundsRef` 触发一次最新 bounds 同步。
  - `ensureLive`：同样改为测量或等待有效 rect（拿到有效 rect 后才标记 `liveInitializedTabRef`，避免 StrictMode 销毁重跑时漏开），拿不到时进入 error 状态而不是用占位坐标 open；同步调用改用 `syncBoundsRef` 避免 await 后闭包里的 `isLive` 过期。
  - bounds 对齐 effect 依赖补充 `eventsClient`，client 就绪/变化后立即补发一次。
- `src/IM/frontend/src/desktop/desktop-sidebar-stream.ts`
  - `sendBounds()` 记录每个 tab 的最新目标 bounds；只有 `sendJson` 真正发送成功才写入 `lastBoundsSig`，发送失败保持可重试。
  - `sendJson` 返回是否发送成功；新增 `resendAfterOpen()` 在 ws onopen（含重连）时重放 `sidebar_focus` 与所有 tab 的最新 bounds；`stop()` 与 `clearCachedBounds()` 同步清理目标 bounds 缓存。
- `src/IM/frontend/src/features/chat/artifacts/desktop-sidebar-host-panel.tsx`
  - `eventsClient` 由 ref 改为 React state（同时移除原 ref，文件保持 ≤800 行源码上限）；聚焦/失焦处理直接用 state；创建后 setState 触发子组件重渲染并补发 bounds；`renderBrowserView` 的 `useCallback` 依赖补上 `eventsClient`，避免记忆化回调继续传旧的/已停止的 client；blocked 拒绝回滚时一并恢复原标题。
- 测试：
  - `sidebar-browser.test.tsx`：新增「空白页打开必须等 viewport 量到真实 rect、绝不用占位 bounds」、新增「WS 未 OPEN 时 bounds 不缓存签名、重连后重放最新 bounds」；jsdom 下为 viewport 提供真实尺寸矩形；空白页/恢复/重试/403 用例改为受控状态宿主（`StatefulBrowser`）真实应用 `onUpdateTab`。
  - `sidebar-browser-nav-generation.test.tsx`：适配空白页提交后立即进入 live 乐观态（重新点开地址栏提交第二个 URL），保持原有乱序竞态断言。
  - `desktop-sidebar-host-panel.test.tsx`：新增用例验证 `eventsClient` 经 state 传给 `SidebarBrowserView` 后会以实测 bounds 调用 `sendBounds`；`sidebar-browser.test.tsx` 补充 ensureLive 等待有效 rect、乐观态回滚顺序与标题恢复、`stop()` 清理重放缓存的断言。
- 提交：
  - `f7074765e`（`fix(bugfix-1252): keep sidebar browser child WebView bounds in sync on Windows`）
  - `66ec50ba6`（`fix(bugfix-1252): address review findings for sidebar bounds sync`）
  - `5081160b1`（`fix(bugfix-1252): address maintainer review of retry show timing, rollback baseline and closed-tab bounds`）

## 第二轮：维护者 PR review 修复

维护者在 PR #1052 评论（`2026-12-30T12:51:08Z`）指出三处问题并要求补回归用例：

1. **P1 · 重试时在有效坐标就绪前发出 `show`**：`openOrNavigateUrl()` 在等待布局前就设置了 `liveInitializedTabRef`，乐观切到 live 后 `ensureLive` effect 把它当成已初始化窗口，零尺寸时先发 `show`，随后才 `open`（合并候选顺序 `show → open`）。修复：
   - 新增 `pendingOpenTabRef` 表示「显式打开正在等待布局/open 结果」；`openOrNavigateUrl()` 在 `shouldOpen` 分支先置 pending，`ensureLive` 顶部遇到 pending 直接返回，不 `show` 也不重复 `open`。
   - 仅在 `openDesktopSidebarBrowser` 成功（且过了 `navSeq`/挂载校验）后才同时置 `liveInitializedTabRef` 与 `liveReadyTabRef`；失败路径清空 pending 与初始化标记。等待期间不再把旧窗口按旧位置显示，拿到实测 bounds 后由 `open` 直接按新 bounds 显示（原生 `open_or_activate_tab` 已 `set_bounds` + `show`）。
2. **P2 · 连续两次打开都被拒时回滚到第一次的临时状态**：第二次提交用已被第一次乐观改写的 `sourceRef.current` 当回滚基准。修复：
   - 新增 `rollbackSnapshotRef`：第一次 pending 打开前记录最后已确认的 `source/title`；同一 tab 后续仍在 pending 的提交不再覆盖快照。
   - 403 blocked-internal-port / invalid_scheme 拒绝时用该快照回滚（并清空 pending/snapshot），因此两次都失败后回到最初的 `[null, empty, 空白页可见]` 并保留拒绝提示；迟到旧请求仍被 `navSeq` 保护忽略。
   - 普通失败路径与成功路径同步清理 pending/snapshot，避免状态泄漏。
3. **P3 · 标签关闭后连接建立仍重放该标签 bounds**：关闭路径没有清理 `desiredBounds`/`lastBoundsSig`。修复：
   - `desktop-sidebar-host-panel.tsx` 已有 tab-close 拦截器（`registerTabCloseInterceptor`）中，浏览器 tab 真正关闭前调用 `eventsClient?.clearCachedBounds(tab.source.tabId)` 并允许关闭；拦截器依赖补 `eventsClient`。仍打开 tab 的 `resendAfterOpen` 重放不变。
4. **回归测试**：
   - `sidebar-browser-nav-generation.test.tsx`：新增「错误卡片重试在零尺寸时不发 `show`/`open`，拿到有效 rect 后用实测 bounds open（且全程无 `show`）」、「空白页连续两次打开均被 403 拒绝后回滚到 `[null, empty]` 并保留提示，迟到第一次拒绝不改变状态」。
   - `sidebar-browser-closed-tab-replay.test.tsx`（新增）：真实 `DesktopSidebarEventsClient` + mock 取票/WebSocket（保持 CONNECTING），通过 `ArtifactWorkspaceProvider` 打开网页、等 `sendBounds` 后 `closeTab`；socket 变 OPEN 并触发 `onopen` 时已关闭 tab 的 bounds 帧为 0；新开 tab 仍能在下一次 `onopen` 重放 bounds。
   - 说明限制：P1 的 Windows 真机 WebView2「失败后调整侧栏宽度再重试」画面实测尚未执行（需先在本机装齐 Rust/MSVC/Inno Setup 打包工具链），当前前端口令顺序由上述单测证明。

## 多端说明

Platform-Parity-Exempt: 仅修改共享前端中 Desktop 侧栏内嵌浏览器（`isDesktopClient()` 路径）的 bounds 测量与同步逻辑及其单测；不涉及共享契约、IM 服务端或原生协议变更。Desktop macOS 与 Windows 共用同一份前端代码、同一修复生效；Web 浏览器端不使用原生子 WebView，iOS 原生无对应实现，均无需改动。

## 验证

- 相关前端单测：`npm --prefix src/IM/frontend test -- sidebar-browser.test.tsx sidebar-browser-nav-generation.test.tsx desktop-sidebar-host-panel.test.tsx sidebar-browser-closed-tab-replay.test.tsx` → 4 个文件 24 passed（第一轮为 3 个文件 21 passed）。
- 全量前端单测（第二轮后）：`npm --prefix src/IM/frontend test` → 313/313 文件、2684/2684 用例通过（第一轮为 311/312 文件通过、2678/2679 用例通过，唯一失败为并发超时，隔离复跑通过）。
- `npm --prefix src/IM/frontend run build`（`tsc -b && vite build`）→ 通过。
- `python scripts/check_source_size.py` → 阻断 0 份（`desktop-sidebar-host-panel.tsx` 800 行 ≤ 800）；`python scripts/docs_check.py` → 通过；`python scripts/check_platform_parity.py --self-test` → 7/7。
- 行为核对：修前空白页/恢复路径调用 `openDesktopSidebarBrowser` 的 `bounds` 为 `{0,0,420,600}`，修后为 viewport 实测量（测试断言）；WS 未连接时发送的 bounds 不再被签名吞掉，重连后自动重放。
