# bugfix-1211: Windows Desktop Read History & WebView2 Stability Fixes

## 背景与根因

在 Windows 10/11（含默认 `LongPathsEnabled=0`、混合 DPI 多显示器、WebView2 文件锁、MSIX/UWP 默认程序及非 NTFS / 杀软环境）下，桌面端存在 8 项已知缺陷：

1. **BUG-W01 (P0-1 / DEC-W01)**：`read_history::Scope::filename` 生成 199 字符 `<origin64>.<user64>.<conv64>.chat` 文件名，在常见 Windows 用户名（>= 8 字符）下直接超出 Win32 `MAX_PATH`（260 字符）。
2. **BUG-W14 (P1-8)**：登出、切换账号或移除团队时，先尝试 `remove_dir_all` 再关闭存活的 Windows 侧栏 WebView2，且 `teardown_*_and_wipe_partitions` 忽略了 Windows 的 `retired_uuids`，导致被锁定的 WebView2 profile/Cookies 无法清理。
3. **BUG-W15 (P1-9)**：窗口在混合 DPI 多显示器间移动时，`ScaleFactorChanged` 未重新应用侧栏子 WebView 的物理边界，且前端 `DesktopSidebarEventsClient.sendBounds` 去重键不含 `window.devicePixelRatio`，导致相同逻辑 CSS 坐标下 DPI 变更被丢弃。
4. **BUG-W17 (P1-11 / DEC-W03)**：`tray::ensure_main_window` 中 `win.add_child(...)` 失败后未关闭空白 `"main"` 窗口，后续点击托盘被该白屏窗口截胡；且未将缺失 WebView2 Runtime 错误（`0x80070002` / `ERROR_FILE_NOT_FOUND` / `WebView2`）转译为可执行的安装指引。
5. **BUG-W18 (P1-12)**：`reconcile_webview_ui_cache` 在 WebView2 运行时锁住缓存目录导致删除失败后，仍写入/推进 `WebviewUiCacheMarker`，使下次冷启动跳过清理并继续加载旧前端缓存。
6. **BUG-W19 (P1-13)**：Windows 侧栏浏览器未注册 `ICoreWebView2::add_SourceChanged` 和 `add_NavigationStarting`，SPA `pushState`/`replaceState`/hash 导航不同步地址栏，且缺少加载态开始与陈旧 HTTP 状态重置。
7. **BUG-W20 (P1-14)**：`ShellExecuteW` 直接在调用线程以硬编码 `w!("open")` 动词执行，缺少 COM STA 初始化且不兼容非 `"open"` ProgId / MSIX/UWP 处理器。
8. **BUG-W29 (P2 / DEC-W05)**：
   - `system_actions.rs` 将 `:Zone.Identifier` ADS 当作打开已下载附件的硬门禁，在 exFAT/FAT32/SMB/杀软剥离或用户点击解除锁定后误拦；同时缺少下载目录 `create_dir_all` 与 Windows `publish()` 共享冲突重试。
   - `sidebar_browser/windows.rs` 的 `ProcessFailedEventHandler` 未区分 `ProcessFailedKind`，连带将可恢复的 GPU/utility/subframe 进程退出当成致命崩溃销毁标签页。
   - `tray.rs` 的 `"check_update"` 在异步任务线程直接调用 `ensure_main_window`，导致 `show()`/`unminimize()` 与 `set_focus()` 竞态。

## 修复内容

- **BUG-W01**：
  - `apps/desktop/src/read_history.rs`：新快照统一采用 `<origin16>.<user16>.<conv24>.chat`（63 字符），保留按 origin/user 前缀分组与清理语义；透明读取、迁移与清理旧版 199 字符文件；在 Windows 路径 > 240 UTF-16 字符时自动启用 `\\?\` verbatim 路径回退。
  - `apps/desktop/src/read_history_tests.rs`：新增 63 字符兼容迁移测试与 Windows >= 70 字符目录（及 > 240 字符 verbatim 路径）读写测试。
- **BUG-W14**：
  - `apps/desktop/src/sidebar_state.rs`：新增 `retire_identity`、`retire_origin`、`record_pending_cleanup_uuids` 与 `prune_cleaned_pending_uuids`。
  - `apps/desktop/src/host_server/sessions.rs` 与 `apps/desktop/src/host_server/workspaces.rs`：登出、切号、移团队时先记录待清理 UUID 而不提前删目录，随后关闭原生 WebView。
  - `apps/desktop/src/sidebar_browser/mod.rs` 与 `apps/desktop/src/sidebar_browser/profile_cleanup.rs`：在主线程 `wv.clear_all_browsing_data()` + `wv.close()` 执行完毕后，于后台带退避重试删除 Windows retired profile 目录，仍被锁定的 UUID 保留在 `pending_cleanup_uuids` 中由下次冷启动在 WebView2 打开前彻底清扫。
- **BUG-W15**：
  - `apps/desktop/src/sidebar_browser/geometry.rs`、`apps/desktop/src/sidebar_browser/mod.rs` 与 `apps/desktop/src/tray.rs`：记录每个存活标签页的 `last_bounds`，在 Windows `WindowEvent::ScaleFactorChanged` 时按新 `scale_factor` 计算物理像素边界并重新应用。
  - `src/IM/frontend/src/desktop/desktop-sidebar-stream.ts`：在 `sendBounds` 去重键中加入 `window.devicePixelRatio`。
- **BUG-W17**：
  - `apps/desktop/src/tray.rs`：`win.add_child(...)` 失败时立即调用 `let _ = win.close();` 防止空白 `"main"` 窗口泄漏，并通过 `format_main_webview_init_error` 将缺失 WebView2 Runtime 错误转译为清晰的安装指引。
- **BUG-W18**：
  - `apps/desktop/src/local_node/webview_cache.rs`：使用 `CachePurgeReport` 记录存在/已清/失败数量；当任一缓存目录因锁定删除失败时，跳过写入 `WebviewUiCacheMarker` 并记录 WARN，留待下次冷启动前清理。
- **BUG-W19**：
  - `apps/desktop/src/sidebar_browser/windows.rs`：注册 `add_NavigationStarting`（忽略已取消导航，重置 `http_status` 并推送 `is_loading: Some(true)`）与 `add_SourceChanged`（同步 SPA/hash URL 变化）。
- **BUG-W20**：
  - `apps/desktop/src/local_node/shell.rs`、`apps/desktop/src/local_node.rs` 与 `apps/desktop/src/system_actions.rs`：抽离共享 `shell_execute_windows_sta`，在独立 COM STA 线程（`CoInitializeEx(COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE)` + `CoUninitialize`）上以 `PCWSTR::null()` 默认动词调用 `ShellExecuteW`。
- **BUG-W29**：
  - `apps/desktop/src/system_actions.rs`：保留下载时尽力写入 `:Zone.Identifier`，但打开校验改以已追踪记录归属、文件句柄 identity/mtime/size、非符号链接/重解析点及安全扩展名白名单为准；下载前 `create_dir_all`，并在 `publish()` 外层增加 Windows 共享/访问冲突重试。
  - `apps/desktop/src/sidebar_browser/windows.rs`：`ProcessFailedEventHandler` 仅对 `BROWSER_PROCESS_EXITED` 与 `RENDER_PROCESS_EXITED` 执行标签页 teardown，忽略可自愈的 GPU/utility/subframe 退出。
  - `apps/desktop/src/tray.rs`：`"check_update"` 通过 `app.run_on_main_thread` 调度 `ensure_main_window_or_report`，消除后台线程聚焦竞态。

## 验证

Platform-Parity-Exempt: `src/IM/frontend/src/desktop/desktop-sidebar-stream.ts` 仅属于桌面端原生侧边栏 WebView 几何边界上报（补充 `window.devicePixelRatio` 键以修复 Windows 混合 DPI 布局错位），原生 iOS 客户端无桌面侧边栏 WebView。

- `cargo test --locked --manifest-path apps/desktop/Cargo.toml --test attachment_transfer --test im_auth --test instance_lock`：10 passed, 0 failed（1 ignored）。
- `cargo test --locked --manifest-path apps/desktop/Cargo.toml --lib` 对应模块（`read_history` 13 passed、`webview_cache` 1 passed、`sidebar_browser` 11 passed、`sidebar_state` 3 passed、`system_actions` 5 passed、`tray::tests` 5 passed、`host_server::tests::sidebar` 1 passed、`host_server::tests::history` 3 passed；全量 `--lib` 211 passed，仅 3 项未安装根 pnpm / 未构建 `im-server` 的跨进程环境依赖测试失败）。
- 前端：`npx vitest run src/features/chat/artifacts/sidebar-browser.test.tsx src/features/chat/artifacts/sidebar-shell.test.tsx`（14 passed）及 `npm run build`（`tsc -b && vite build`）通过。
- `python scripts/check_source_size.py`：生产源码 1312 份，存量 103 份，阻断 0 份；所有既有 >800 行基线文件均严格缩减至基线以下，新建测试文件均 <= 400 行。
