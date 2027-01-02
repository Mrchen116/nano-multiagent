# feat-1205: Windows 任务栏未读数红色数字角标（1–9 / 9+）

## 背景与问题

当前 `apps/desktop/src/tray.rs` 在主窗口创建（L512）和未读数更新（L643）时统一调用 Tauri 2 的 `win.set_badge_count(...)`：
- 在 macOS 上，`set_badge_count` 原生渲染 Dock 图标红色未读数字角标，体验正常；
- 在 Windows 上，Tauri 2 文档明确标注 `Window::set_badge_count` 不受支持（no-op，须改用 `Window::set_overlay_icon`），导致 Windows 任务栏图标始终没有未读数角标，用户最小化或遮挡窗口时只能把鼠标悬停到系统托盘图标上才能察觉未读消息。

用户已明确拍板产品决策 **DEC-06（方案 A）**：
- 在 Windows 上通过 `Window::set_overlay_icon` 在任务栏图标右下角展示高 DPI 清晰的红色圆形数字角标：
  - `total_unread == 0`：清除叠加角标（`set_overlay_icon(None)`）；
  - `1..=9`：居中展示清晰白色粗体数字 `1`–`9`；
  - `total_unread >= 10`：居中展示清晰白色粗体 `9+`；
- 与 macOS Dock 未读数角标和系统托盘文案实时同步，涵盖新消息、已读清零、静音切换、退出登录、切换团队、后台模式首开主窗口以及从托盘重新显示主窗口全链路。

## 范围与目标

### In Scope
1. **跨平台纯 Rust 任务栏数字角标渲染与分发模块（`apps/desktop/src/taskbar_badge.rs` + `apps/desktop/src/lib.rs`）**：
   - 新增内聚模块 `apps/desktop/src/taskbar_badge.rs`（避免继续增大存量 1371 行的 `apps/desktop/src/tray.rs`）；
   - 纯 Rust 内存渲染 `32×32` 高 DPI 抗锯齿红色圆形角标 RGBA 位图（含高对比度红色实心圆 `#E53935`、轻微抗锯齿边缘与高清晰居中白色像素字形 `1`–`9` 及 `9+`），不依赖外部字体文件或系统 GDI/DirectWrite，零外部失败面且可在 macOS/Linux/Windows 全平台直接编译与像素级单测；
   - 提供统一窗口分发函数 `apply_window_unread_badge(win: &tauri::Window, total_unread: u64)`：
     - Windows（`#[cfg(target_os = "windows")]`）：通过 `render_taskbar_badge_rgba(total_unread)` 构造 `tauri::image::Image::new_owned(rgba, w, h)` 调用 `win.set_overlay_icon(Some(icon))`，未读为 `0` 时调用 `win.set_overlay_icon(None)`；
     - 非 Windows（macOS 等，`#[cfg(not(target_os = "windows"))]`）：保持既有 `win.set_badge_count` 行为并安全钳制 `total_unread.min(i64::MAX as u64) as i64`。
2. **主窗口全生命周期角标同步（`apps/desktop/src/tray.rs`）**：
   - 将 `ensure_main_window` 新建主窗口（L512）与 `TauriUiCoordinator::update_unread_badge`（L643）两处统一改为调用 `crate::taskbar_badge::apply_window_unread_badge(&win, ...)`；
   - 在 `ensure_main_window` 复用已存在隐藏窗口并调用 `win.show()` / `win.unminimize()` 后（L376-384），补充同步调用 `apply_window_unread_badge(&win, current_unread)`，防止 Windows 窗口隐藏至托盘期间任务栏按钮被销毁重建后丢失已累积的未读叠加角标。
3. **规格同步（`docs/specs/im/desktop-client.md`）**：
   - 在 Desktop 原生通知与角标相关 Scenario 中明确 Windows 任务栏红色数字叠加角标（`1–9` / `9+`、归零清除及从托盘恢复显示时同步呈现）与 macOS Dock 角标一致生效。

### Out of Scope
- 不改变未读数计算规则、通知撤回逻辑、静音/只读过滤规则或前后端 HTTP/IPC 协议（无需递增 `shell_protocol`）；
- 不修改系统托盘图标本身（系统托盘继续通过 `format_status_label` 与 `format_tray_tooltip` 展示完整准确未读数）。

## 验收标准

1. **状态映射精确**：`0` 对应 `None`（清除角标），`1..=9` 渲染对应数字 `1`–`9`，`10`、`99`、`u64::MAX` 统一渲染 `9+`，每档位图互不相同且尺寸固定为 `32×32`（`32 * 32 * 4 == 4096` 字节有效 RGBA）。
2. **视觉清晰可辨**：角标圆形居中饱满、边缘平滑抗锯齿、四角透明背景不遮挡底图标，白色数字/加号在红底内高对比度居中且无裁切或像素溢出。
3. **全生命周期不丢角标**：新建窗口、实时未读变更（递增/递减/归零）以及从系统托盘重新显示隐藏窗口后均同步更新任务栏角标；macOS Dock 角标行为保持 100% 兼容不退化。
4. **门禁全绿**：`cargo test --manifest-path apps/desktop/Cargo.toml taskbar_badge` 及 `tray` 相关测试全部通过，`check_source_size.py`（0 阻断）、`check_platform_parity.py`、`docs_check.py` 全部通过。
