# bugfix-1145 审查记录

- **Change Unit**：`bugfix-1145-macos-sidebar-browser-bounds`
- **路径类型**：Bugfix lite
- **executed_base**：`2178374a0`（`origin/develop`）
- **validated_at**：`2dc663244`
- **effective_through**：`2dc663244`
- **整体结论**：Approved

## 审查结果

| 审查编组 / 检查项 | 能力与执行者 | 判断 | 证据与说明 |
|---|---|---|---|
| macOS 侧边栏子 WebView 标题栏坐标补偿与 3 处定位点闭环 | `change-code-review`（独立审查者 `118a304a`） | pass | 核对 `tray.rs`、`tauri-runtime-wry 2.12.5`、`wry 0.57.4` 与 `sidebar_browser/{mod.rs,macos_bounds.rs}`：确认新建（`add_child`）、已存活切回（`set_bounds`）与动态布局同步（`set_bounds`）全部 3 处定位点均在主线程调用 `resolve_child_bounds_on_main_thread`，`convertRect_fromView` 坐标方向、非 flipped/flipped 与 `NaN`/负值边界正确；2 项 Non-blocking 建议（`MainThreadMarker::new()` 前移至 `top_content_inset_for_window` 入口、移除多余 `#![allow(non_snake_case)]`）均已于 `2dc663244` 收口。 |
| 跨端隔离、安全边界与在途 PR 兼容性 | `change-code-review`（独立审查者 `118a304a`） | pass | 仅使用公开 AppKit API（零私有 SPI、零 `msg_send!`、零 `Cargo.toml` 改动）；受 `#[cfg(target_os = "macos")]` 严格门控，Windows `WebView2` 经核对 `wry-0.57.4/src/webview2/mod.rs` 走 Win32 `WS_CHILD` 客户区坐标不受影响；未修改 `tray.rs`、`macos.rs` 或前端样式，与在途 `#919`（`CrewdenWebViewHostView`）及 `#925`（四栏工作台）零冲突且动态兼容。 |
| 规格增量校对 | `change-code-review`（独立审查者 `118a304a`） | no spec delta | 对照 `docs/specs/im/desktop-client.md`（L497–516），修复仅消除 macOS 原生子视图坐标偏移以还原既有单行地址栏与搜索条呈现，无用户可见规格变更。 |
| 原生组合窗口与回归测试验证 | 作者（本机 macOS 26.5.2） | pass | `cargo check --all-targets` 零告警；`sidebar_browser` 9/9、`tray::tests` 4/4、`sidebar_state::tests` 3/3、`attachment_transfer` 9/9、`instance_lock` 1/1 通过；独立 AppKit 双 `WKWebView` 探针先复现未修前 `32pt` 顶部遮挡与底部白边，随后链接本分支 `crewden_desktop::sidebar_browser::SidebarBrowserManager` + `tauri 2.12.7` 在真实 macOS `NSWindow` 实测新建、`⌘F` 展开、已存活切回与 `1470×861pt` 缩放四路径均达成 `childTop == toolbarBottom` 与 `bottomGap == 0.0pt`。 |

## Findings 与处置记录

- **Blocking**：无。
- **Non-blocking（均已关闭于 `2dc663244`）**：
  1. 将 `MainThreadMarker::new()` 守卫前移至 `top_content_inset_for_window` 入口（在 `window.ns_window()` 与 `&NSWindow` 转换之前），避免未来调用方误从后台线程触发 AppKit `autorelease`。
  2. 移除 `apps/desktop/src/sidebar_browser/macos_bounds.rs` 顶部多余的 `#![allow(non_snake_case)]`。

## 桌面原生验收表

桌面操作范围：全屏

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 全屏 | macOS WKWebView | 缺口 | `2dc663244` | 尚未在完整打包 `Crewden.app`（macOS SDK 15.5）中点击原生绿色全屏按钮做真人全屏进出目视检查 | 已在 `macos_bounds::tests` 覆盖全屏 `contentLayoutRect == contentView.bounds -> 0pt` 逻辑，并在隔离 Tauri 2 + `crewden_desktop` 原生窗口实测 `1280×840pt` 与 `1470×861pt` 缩放及新建/搜索条/切回四路径（`childTop == toolbarBottom`、`bottomGap == 0.0pt`），完整打包 `Crewden.app` 原生全屏进出待候选包真人复核 | 未触碰日常安装客户端与 CuaDriver/TCC 系统权限，完整打包 `Crewden.app`（SDK 15.5）原生全屏切换与真人目视截屏留待候选包复核 |
| 全屏 | Windows WebView2 | 不涉及 | `2dc663244` | 无 | 无 | 本次全部代码受 `#[cfg(target_os = "macos")]` 门控；核对 `wry-0.57.4/src/webview2/mod.rs`，Windows 子 WebView 为父 `HWND` 客户区 `WS_CHILD` 窗口，不存在 macOS `FullSizeContentView` 标题栏坐标偏移问题（本机无 Windows 10/11 宿主机，未在 Windows 真机实测） |

## 流程收口

- **验证命令与结果**：
  - `cargo check --manifest-path apps/desktop/Cargo.toml --all-targets`：通过（零告警）。
  - `cargo test --manifest-path apps/desktop/Cargo.toml --lib sidebar_browser`：9 passed。
  - `cargo test --manifest-path apps/desktop/Cargo.toml --lib tray::tests`：4 passed；`sidebar_state::tests`：3 passed。
  - `cargo test --manifest-path apps/desktop/Cargo.toml --test attachment_transfer --test im_auth --test instance_lock`：10 passed（`im_auth` 1 ignored）。
  - 隔离 Tauri 2 + `crewden_desktop` 原生 macOS 窗口实测：新建、`⌘F` 搜索条展开、已存活切回与 `1470×861pt` 缩放全部 `0.0pt` 误差通过，临时目录 `/tmp/bugfix-1145-native-verify` 已清理。
  - 仓库治理脚本（`check_change_unit_archived.py`、`check_desktop_acceptance.py`、`check_platform_parity.py`、`check_source_size.py`、`docs_check.py`）：全部通过。
- **开放问题**：无
- **结论**：Approved
