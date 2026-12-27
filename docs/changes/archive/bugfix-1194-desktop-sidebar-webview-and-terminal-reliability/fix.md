# bugfix-1194-desktop-sidebar-webview-and-terminal-reliability

## 1. 背景与问题

桌面端右侧工作台（内置浏览器 WebView 与本地交互终端 PTY）在 Windows 与跨平台运行中存在 4 类根因可靠性缺陷：

1. **侧栏浏览器失败重试无效、`nav_state` 冲掉错误页与 `live_tabs` 幽灵残留**（External `10`）：
   - `SidebarBrowserManager::open_or_activate_tab` 在调用主线程 `create_native_child_webview` 之前先向 `live_tabs` 插入记录；若 `ensure_partition_uuid`、主线程派发、5 秒超时或原生视图创建失败，未回滚 `live_tabs`，后续重试误判为已存在标签而仅执行 `show()` 并广播 `nav_state(is_loading: false)`。
   - 导航失败（`navigation_failed`）后原生子 WebView 仍留在 `live_tabs`；WebView2 错误页触发的被动 `DocumentTitleChanged` / `HistoryChanged` / `FaviconChanged` 会发出 `nav_state`，前端 `DesktopSidebarHostPanel` 无条件将 `runtimeState` 改回 `"live"` 冲掉错误卡；点击错误卡 Retry 调用 `/sidebar/browser/open` 时，后端因命中 `live_tabs` 仅执行 `show()` 而未真正重新导航（且 WebView2 对错误页执行 `reload()` 无法恢复原 URL）。
   - WebView2 `NavigationCompleted(IsSuccess=false)` 未过滤 `COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED`，主动停止或下载中断会误报页面加载失败。
2. **侧栏下载取消竞态与 Windows 保留设备文件名**（External `11` + `P3-2(sidebar_browser)`）：
   - `SidebarBrowserManager::handle_download_action("cancel")` 未校验下载是否已处于终态（`completed`/`cancelled`/`failed`），且在异步派发原生取消前立即在 HTTP 线程执行 `fs::remove_file(&dl.dest_path)`，可能误删已完成下载或与 WebView2/WKWebView 写入句柄产生竞态。
   - `unique_path_in_dir` 未拦截 Windows 保留设备名（`CON`、`PRN`、`AUX`、`NUL`、`COM1`–`COM9`、`LPT1`–`LPT9` 及其带扩展名变体如 `CON.txt`、`nul .tar.gz`）和 stem 末尾空格/点。
3. **侧栏终端回放/实时流边界重复与 broadcast lag 静默丢字节**（External `13`）：
   - `LiveTerminalSession::subscribe_with_replay` 先 `tx.subscribe()` 再锁 `state` 拍快照，且读者线程在解锁后发送 broadcast，导致边界输出既出现在快照又出现在实时流中重复渲染，或与退出事件乱序。
   - `run_sidebar_terminal_ws` 在 `RecvError::Lagged(_)` 时直接 `continue`，静默丢弃突发终端输出及 ANSI 控制序列，可能破坏 xterm 状态。
4. **侧栏终端 WebSocket 断连假活、`pendingInput` 泄漏与活会话重连缺失**（External `12`）：
   - `DesktopTerminalStream` 在 WebSocket 正常关闭（`onclose`）时不通知上层回调，UI 停留在绿色 `"running"`；由于 `this.ws` 置空但 `this.closed` 仍为 `false`，断连后的按键持续积压在 `pendingInput`。
   - 终端票据为一次性且无重连路径，用户只能 Restart 杀掉仍在运行的本地 Shell，丢失目录、环境变量与长跑任务。

## 2. 根因修复方案

1. **浏览器生命周期原子化与失败态状态机**（`apps/desktop/src/sidebar_browser/mod.rs`、`windows.rs`、`macos.rs`、`src/IM/frontend/src/features/chat/artifacts/desktop-sidebar-host-panel.tsx`、`sidebar-browser-view.tsx`）：
   - `LiveBrowserTab` 新增 `last_nav_failed: bool` 与 `record_nav_failure(...)`；当 `last_nav_failed` 为 `true` 时，被动元数据事件（`is_loading == None`，如标题/历史/favicon）不清除失败态也不广播 `nav_state`。
   - `open_or_activate_tab` 在创建原生 WebView 失败、派发失败或超时时，按 `last_used_seq` 原子回滚 `live_tabs` / `snapshots`（主线程超时后若晚到创建成功，检测到已被回滚则立即关闭该孤儿视图）；对已存在但处于 `last_nav_failed == true` 的标签，重新激活时清除失败态并强制执行 `wv.navigate(parsed_url)` 且广播 `is_loading: true`（同时 `perform_action("reload")` 在 `last_nav_failed` 时也改为导航至 `tab.url`）。
   - WebView2 过滤 `COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED`；macOS `favicon` 脚本消息改为 `is_loading = None` 以免误清失败态；前端 `DesktopSidebarHostPanel` 对 `runtimeState === "error"` 忽略 `is_loading == null` 的被动 `nav_state`，`SidebarBrowserView` 在错误/崩溃/懒恢复重试时正确进入 `isLoading: true`。
2. **下载终态状态机与 Windows 安全文件名**（新增 `apps/desktop/src/sidebar_browser/downloads.rs`，联动 `mod.rs`、`windows.rs`、`macos.rs`）：
   - `unique_path_in_dir` 规范化首段并拦截 Windows 保留设备名（前缀 `_`），同时清理 stem 尾部空格与点号。
   - 为下载引入 `downloading -> cancelling -> cancelled | completed | failed` 终态保护：`update_download_progress` 拒绝终态被覆盖；`handle_download_action("cancel")` 对已完成/失败下载返回 `409 download_already_finished` 且绝不删文件，对进行中下载标记 `cancelling` 后在原生取消回调确认未完成并释放文件句柄后再删除残留文件并转为 `cancelled`（Windows 在 `StateChanged(INTERRUPTED/USER_CANCELED)`，macOS 在 `WKDownload::cancel` completion handler）。
3. **终端单调序号回放与 Lag Resync**（新增 `apps/desktop/src/sidebar_terminal_buffer.rs`，联动 `sidebar_terminal.rs`、`host_server/sidebar_terminal.rs`、`desktop-terminal-stream.ts`、`sidebar-terminal-runtime.ts`）：
   - `TerminalRuntimeState` 维护单调 `next_seq`，在持有 `state` 锁期间原子完成 `replay.push`、`next_seq += 1` 与 `tx.send(TerminalStreamEvent::Output { seq, data })`（`Exit` 同样在锁内赋序号并广播）；`subscribe_with_replay` 与 `resync_session` 在持有 `state` 锁期间订阅 `tx` 并拍下 `(replay, seq, running, exit_code)`，WS 循环丢弃 `seq <= last_sent_seq` 事件，彻底消除重复与空洞。
   - `RecvError::Lagged(skipped)` 时调用 `resync_session` 原子重同步，发送 `{ type: "resync", data, skipped }` 并重置前端 xterm；若已退出则补发 `exit`。
4. **终端断连状态暴露、输入清理与活会话无损重连**（`sidebar_terminal.rs`、`host_server/sidebar_terminal.rs`、`desktop-terminal-stream.ts`、`sidebar-terminal-runtime.ts`、`sidebar-terminal-view.tsx`、`artifact-panel.css`）：
   - `LiveTerminalSession` 记录 `(tab_id, cwd, cwd_label, shell_name)` 及 `has_attached_once: AtomicBool`；`/desktop/v1/sidebar/terminal/create` 若命中同一 `(storage_key, user_id, conversation_id, tab_id)` 且仍在运行中的 PTY，则原地 resize 并签发新一次性 WS 票据实现无损重连（保持 `desktop-shell-protocol.json` 完全向后兼容），重连后首帧下发 `resync` 避免重复渲染。
   - `DesktopTerminalStream` 引入显式连接状态机，仅在 `connecting` 期缓存输入，关闭时清空 `pendingInput`/`pendingResize` 并通过 `onDisconnect` 通知上层。
   - `sidebar-terminal-runtime.ts` 与 `SidebarTerminalView` 新增 `disconnected` 状态、有限次自动退避重连与手动“重新连接”操作；“重新启动”先 `await closeDesktopSidebarTerminal` 再新建 PTY，确保不误连旧会话。

## 3. 验证计划

- Rust 单元与集成测试：`cargo test --manifest-path apps/desktop/Cargo.toml`（覆盖 `live_tabs` 回滚、失败重试状态机、被动 `nav_state` 屏蔽、下载终态/取消防误删与 Windows 保留文件名、终端序号回放零重复、lag resync 与同 tab 活会话重连）。
- 前端 Vitest：`pnpm --dir src/IM/frontend test`（覆盖 `DesktopTerminalStream` 断连清理 `pendingInput`/`resync`、`sidebar-terminal-runtime` 自动/手动重连与 `SidebarTerminalView` 断连横幅、`SidebarBrowserView` / `DesktopSidebarHostPanel` 失败重试不被被动 `nav_state` 冲掉）。
- 仓库门禁：`check_source_size.py`、`check_platform_parity.py`、`docs-check`、`test_runtime_dependency_contract.py`、`test_test_naming_and_size_contract.py`、`check_change_unit_archived.py`。

Platform-Parity-Exempt: 仅修改 Desktop 原生侧栏子 WebView 与本地 PTY 终端（含前端桌面专属流与侧栏组件），iOS 不存在桌面侧栏多 WebView 与本地终端能力。
