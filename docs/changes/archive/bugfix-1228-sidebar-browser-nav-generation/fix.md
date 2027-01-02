# bugfix-1228-sidebar-browser-nav-generation

## 1. 背景与问题（R2-P08）

桌面端右侧栏原生内嵌浏览器（macOS WKWebView / Windows WebView2）在冷启动快速连续输入多个网址或原生视图创建期间发生并发激活时，存在 3 处相互耦合的根因缺陷：

1. **前端导航请求无代次校验，乱序应答或晚到失败覆写新地址**：
   - `src/IM/frontend/src/features/chat/artifacts/sidebar-browser-view.tsx` 中 `openOrNavigateUrl` 与 `ensureLive` 发起 `openDesktopSidebarBrowser` / `actOnDesktopSidebarBrowser` 时缺少单调递增的请求序号（`navSeqRef`）校验。
   - 空白/非 live 标签快速连续提交 `URL1`、`URL2` 后，若 `URL1` 晚于 `URL2` resolve，其 `applyLiveTabState(true)` 会将界面 `url`/`title` 覆写回 `URL1`；若 `URL1` 晚到失败，其 `catch` 分支还会清零 `liveInitializedTabRef.current` 并把界面改写为 `URL1` 的错误卡。
   - 若挂载恢复 `ensureLive` 仍在飞时用户显式提交新网址，`openOrNavigateUrl` 因提前设置了 `liveInitializedTabRef` 可能走 `navigate` 而在后端尚未建表时静默丢失，或被晚到的 `ensureLive` 失败覆写。
2. **后端 `open_or_activate_tab` 已存活分支忽略用户显式提交的新 URL**：
   - `apps/desktop/src/sidebar_browser/mod.rs` 在 `live_tabs` 已命中 `tab_id` 时，仅当 `existing.last_nav_failed == true` 才执行 `wv.navigate(parsed_url)`；对健康标签（包括首次 `open(URL1)` 刚插入 `live_tabs` 后紧随而来的 `open(URL2)`）会忽略新 URL，并回放包含旧 `URL1` 的 `nav_state` 快照。
3. **后端 `last_used_seq` 同时充当 LRU 序号与原生 WebView 创建代次，导致误关新 WebView 或漏回滚**：
   - `LiveBrowserTab::last_used_seq` 既用于 `geometry.rs` 的 LRU 淘汰排序，又被 `is_tab_live_with_seq` 和 `rollback_pending_tab` 用作原生子 WebView 创建校验令牌。
   - 若原生 `create_native_child_webview` 尚未完成前，同一标签收到 `perform_action("show")` 或第二次 `open_or_activate_tab`，`last_used_seq` 被刷大：主线程创建完成后判定不匹配并立刻 `wv.close()` 误关刚建好的新 WebView（白屏死标签）；反过来创建超时/失败时 `rollback_pending_tab` 也会因不匹配而漏删坏记录。

## 2. 根因修复方案

1. **后端拆分不可变创建代次 `creation_gen` 与纯 LRU 序号 `last_used_seq`**（`apps/desktop/src/sidebar_browser/mod.rs`）：
   - `LiveBrowserTab` 新增不可变 `creation_gen: u64`（仅在新建插入 `live_tabs` 时赋值，永不被 `show` 或再次激活修改），`last_used_seq` 专职服务 LRU 淘汰。
   - 将 `rollback_pending_tab` 与 `is_tab_live_with_creation_gen`（替代 `is_tab_live_with_seq`）统一绑定 `creation_gen`，彻底消除创建期间 `show`/二次激活导致的误关新 WebView 与超时漏回滚。
2. **为 `/desktop/v1/sidebar/browser/open` 增加向后兼容的可选 `force_navigate` 字段**（`packages/product-contracts/src/desktop-http.ts`、`desktop-shell-protocol.json`、`node-update.ts`、`apps/desktop/src/generated_desktop_local.rs`、`apps/desktop/src/host_server/sidebar.rs`、`apps/desktop/src/sidebar_browser/mod.rs`）：
   - 契约 `Bodies.sidebarBrowserOpen` 增加 `force_navigate?: boolean`，Rust DTO `SidebarBrowserOpenBody` 使用 `#[serde(default)] force_navigate: bool`，同步推进桌面壳协议版本（macOS `13 -> 14`、Windows `14 -> 15`）并重新生成 `generated_desktop_local.rs`。
   - `open_or_activate_tab` 在 `existing` 命中时：
     - `force_navigate == false`（默认，供 `ensureLive` 切回/重新挂载使用）：维持既有行为，仅 `last_nav_failed` 时重导航，完整保留健康标签的 SPA `pushState`、滚动与表单状态。
     - `force_navigate == true`（供 `openOrNavigateUrl` 用户显式打开/提交/重试使用）：若目标 URL 与当前 `existing.url` 不同（或处于 `last_nav_failed`），立即更新 `existing.url`/`title`/`favicon_url`，在主线程 FIFO 队列中（排在首次创建之后）发送新 `nav_state(is_loading: true)` 并调用 `wv.navigate(parsed_url)`；若视图尚未创建成功/已回滚，则不广播伪加载快照。
3. **前端引入绑定 `tabId` 的单调请求代次 `navSeqRef` 与就绪态跟踪**（`src/IM/frontend/src/desktop/desktop-api.ts`、`src/IM/frontend/src/features/chat/artifacts/sidebar-browser-view.tsx`）：
   - `SidebarBrowserView` 维护 `navSeqRef`、`activeTabIdRef`、`mountedRef` 与 `liveReadyTabRef`；`openOrNavigateUrl` 与 `ensureLive` 发起请求前均分配最新 `reqSeq`，并在 tab 切换或卸载时推进 `navSeqRef`。
   - 在 `await` 成功与 `catch` 分支中严格校验 `isCurrentNavRequest(reqSeq, reqTabId)`，过期应答与过期失败一律丢弃（不覆写较新 URL、不弹过期错误、不误清 `liveInitializedTabRef`/`liveReadyTabRef`），仅保留真实后端淘汰通知 `onEvictedTabs`。
   - `openOrNavigateUrl` 传 `force_navigate: true`（且在 `liveReadyTabRef.current !== tabId` 时走 `openDesktopSidebarBrowser` 确保压过在途 `ensureLive`），`ensureLive` 不传 `force_navigate` 以保护 SPA 状态。

## 3. 验证计划

- Rust 单元与 HTTP 集成测试：`cargo test --manifest-path apps/desktop/Cargo.toml --lib sidebar_browser` 与 `--lib host_server::tests`（含新增 `nav_generation_tests.rs` 与 `host_server/tests/sidebar.rs` 用例，覆盖 `creation_gen` 抗 `show`/二次激活干扰、超时回滚、`force_navigate` 开关与 SPA 保留）。
- 前端 Vitest 与 TypeScript 编译：`sidebar-browser.test.tsx`、`sidebar-browser-nav-generation.test.tsx`、`desktop-sidebar-host-panel.test.tsx` 及 `npx tsc -b`。
- 契约与仓库门禁：`pnpm run check:client-contracts`、`vitest run apps/desktop/tests/http-contracts.test.ts`、`pytest tests/unit/test_desktop_packaging.py -k test_desktop_shell_protocol_versions`、`check_source_size.py`、`check_platform_parity.py`、`check_change_unit_archived.py`、`test_test_naming_and_size_contract.py`。

Platform-Parity-Exempt: 仅修复桌面端（macOS/Windows）侧栏原生内嵌浏览器的导航请求代次竞态与 creation_gen 混淆缺陷，Web 浏览器端与原生 iOS 无 SidebarBrowser 原生 WebView 宿主
