# bugfix-1130 审查记录

- **Change Unit**：`bugfix-1130-macos-child-webview-keydown`
- **路径类型**：Bugfix lite
- **validated_at**：`d7558785b`
- **effective_through**：`d7558785b`
- **整体结论**：Approved

## 审查结果

| 审查编组 / 检查项 | 能力 | 判断 | 证据与说明 |
|---|---|---|---|
| M1-fix macOS 主窗口容器视图与响应链隔离 | change-code-review | pass | 首轮独立审查发现离树 `TaoView` 会导致多 WebView 窗口 `inner_size()` / `WindowEvent::Resized` 冻结（Blocking #1）及 3 项加固项；在 `d7558785b` 补齐 `setFrameSize:` 镜像、`postsFrameChangedNotifications(false)`、清理 `initialFirstResponder`、安装幂等与失败关闭空窗后，二轮复审结论 `Approved`。 |
| 跨端与作用域边界检查 | change-code-review | pass | 所有改动均严格限定在 `#[cfg(target_os = "macos")]`（`apps/desktop/Cargo.toml`、`lib.rs`、`macos_window_host.rs`、`tray.rs`），`Cargo.lock` 无变更；未捆绑未经复现的 `Cmd+W` 改动，未触碰 Windows/Web/iOS/Node 及前端/服务端文本过滤。 |
| 规格增量核对 | change-code-review | no spec delta | 属于 macOS 原生响应链回归修复，恢复输入框边界方向键正常行为，无用户可见规格变更。 |

## Findings 与处置记录

1. **首轮阻塞项（已修复并复审通过）**：`tao 0.37.3` 的 `WindowDelegate::inner_size()` 读取原 `TaoView::frame()`，而在多 WebView（`has_children == true`）窗口中 `tauri-runtime-wry 2.12.5` 直接委托 `window.inner_size()`，导致 `setContentView` 脱离 `TaoView` 后 `win.inner_size()`、`WindowEvent::Resized` 和 `MainWindowMinimum::update` 停留在初始尺寸。
   - **处置**（`d7558785b`）：在 `CrewdenWebViewHostViewIvars` 中持有离树 `replaced_view`（无循环引用），先关闭其 `postsFrameChangedNotifications`，并在 `setFrameSize:` 中先调 `super` 再镜像更新 `replaced_view.setFrameSize(new_size)`；`TaoView` 仍完全脱离视图树与响应链。
2. **首轮非阻塞项（已全部收口）**：
   - `ns_window.setInitialFirstResponder(None)` 清理 `tao` 遗留的离树弱引用。
   - `install_on_ns_window` 增加 `isKindOfClass(CrewdenWebViewHostView::class())` 幂等保护。
   - `tray.rs` 在 `install_webview_host_content_view(&win)` 失败时主动 `win.close()` 避免遗留空窗口。

## 桌面原生验收表

桌面操作范围：快捷键

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 快捷键 | macOS WKWebView | 缺口 | `d7558785b` | 尚未在带 TCC 辅助功能权限的完整打包 `Crewden.app` 窗口中执行真人按键与缩放交互 | 待在 `Crewden.app` 真包窗口抽检行尾 `→`/行首 `←`、中文/英文输入法组合态、`Cmd+A`/`Cmd+K`/`Cmd+\`/`Cmd+T` 与拖拽缩放联动 | 本机无带 macOS 辅助功能（TCC）授权的 GUI 驱动环境，尚未完成完整打包 `Crewden.app` 真人窗口实操；已通过 `cargo test --lib macos_window_host`（3/3）、`tray::tests`（4/4）、`sidebar_browser::tests`（4/4）、`sidebar_state::tests`（3/3）、`attachment_transfer` + `instance_lock`（10/10）、`cargo check --all-targets` 及同机 macOS 26.5.2 原生 `WKWebView` + 真实 `ChatComposer` 隔离响应链对照验证 |
| 快捷键 | Windows WebView2 | 不涉及 | `d7558785b` | 无 | 无 | 本次全部改动受 `#[cfg(target_os = "macos")]` 门控，Windows 走 WebView2 独立子 `HWND`，不存在 AppKit `TaoView` 响应链冒泡问题 |

## 流程收口

- **验证命令与结果**：
  - `cargo check --manifest-path apps/desktop/Cargo.toml --all-targets`：通过（零新增告警）。
  - `cargo test --manifest-path apps/desktop/Cargo.toml --lib macos_window_host`：3 passed。
  - `cargo test --manifest-path apps/desktop/Cargo.toml --lib tray::tests`：4 passed。
  - `cargo test --manifest-path apps/desktop/Cargo.toml --lib sidebar_browser::tests`：4 passed。
  - `cargo test --manifest-path apps/desktop/Cargo.toml --lib sidebar_state::tests`：3 passed。
  - `cargo test --manifest-path apps/desktop/Cargo.toml --test attachment_transfer --test im_auth --test instance_lock`：10 passed（`im_auth` 1 ignored）。
  - 仓库治理脚本（`check_change_unit_archived.py`、`check_desktop_acceptance.py`、`check_platform_parity.py`、`docs_check.py`）：全部通过。
- **开放问题**：无
