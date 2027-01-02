# feat-1205: Windows 任务栏未读数红色数字角标（1–9 / 9+）— 技术设计

## 整体思路

采用 **独立纯 Rust 高 DPI 位图渲染模块 + 平台分发统一入口 + 三处窗口生命周期同步点（含 Windows 任务栏异步重建补刷）** 的最小根因设计：

1. **新增内聚模块 `apps/desktop/src/taskbar_badge.rs`（在 `apps/desktop/src/lib.rs` 声明 `pub mod taskbar_badge;`）**：
   - **数据结构与映射**：
     - `pub const BADGE_ICON_SIZE: u32 = 32;`（Windows 任务栏叠加图标规范推荐 `16×16` 逻辑尺寸，在 100%–200% DPI 下 `32×32` RGBA 由 DWM/Taskbar 高质量下采样，清晰无锯齿）；
     - `#[derive(Debug, Clone, Copy, PartialEq, Eq)] pub enum BadgeLabel { Digit(u8), NinePlus }`；
     - `pub fn badge_label(total_unread: u64) -> Option<BadgeLabel>`：`0 => None`，`1..=9 => Some(Digit(n as u8))`，`10.. => Some(NinePlus)`。
   - **纯 Rust 抗锯齿 RGBA 渲染器（`pub fn render_taskbar_badge_rgba(total_unread: u64) -> Option<(Vec<u8>, u32, u32)>`）**：
     - 圆形底盘：在 `[0.0, 32.0] × [0.0, 32.0]` 像素格坐标系中以精确几何中心 `(16.0, 16.0)`、外径 `r = 15.0` 使用 4×4 超采样（子像素坐标 `x + (sub + 0.5) / 4.0`）对圆边缘做四象限完全对称的平滑抗锯齿（圆外 alpha = 0，边缘平滑过渡，圆内实心红 `#E53935` `(229, 57, 53, 255)`，外圈 `1px` 深红描边 `#B71C1C` 增强浅色与深色 Windows 任务栏上的辨识度）；
     - 居中粗体白色字形：内置高清晰 `5×7` 粗体像素点阵（数字 `1`–`9`）与 `3×5` 粗体 `+` 符号：
       - 单个数字 `1..=9`：按 `3×3` 像素块放大为 `15×21`，绘制在 `x ∈ [8, 23), y ∈ [5, 26)`（四角距中心最大距离 `≤ 12.91 <= 13.5`，留足红边不被圆弧裁切）；
       - `9+`：为兼顾 100% DPI 下 `2:1` 缩放至 `16×16` 时的像素对齐清晰度，所有 `2×2` 笔画块严格对齐偶数像素边界——`5×7` 的 `'9'`（`10×14`）绘制在 `x ∈ [6, 16), y ∈ [8, 22)`，间隔 `2px`（`[16, 18)`），`3×5` 的 `'+'`（`6×10`）绘制在 `x ∈ [18, 24), y ∈ [10, 20)`，使 100% DPI 下采样后恰为锐利的 `5×7` + `1px` 间距 + `3×5`，且最远外角 `(6, 8)` 距中心仅 `12.81 <= 13.5` 绝不触及圆弧；
     - 所有像素渲染代码无条件编译（不加 `#[cfg(windows)]` 门控），确保 macOS/Linux 本地 `cargo test` 即可直接验证全部 11 种状态（`0`、`1..=9`、`10+`）的 RGBA 尺寸、四象限对称透明、红底像素、白字字形精确点阵校验、边界安全与视觉清晰度。
   - **跨平台窗口应用入口（`pub fn apply_window_unread_badge(win: &tauri::Window, total_unread: u64)`）**：
     - `#[cfg(target_os = "windows")]`：
       ```rust
       let icon = render_taskbar_badge_rgba(total_unread)
           .map(|(rgba, w, h)| tauri::image::Image::new_owned(rgba, w, h));
       let _ = win.set_overlay_icon(icon);
       ```
     - `#[cfg(not(target_os = "windows"))]`：
       ```rust
       let badge = if total_unread > 0 {
           Some(total_unread.min(i64::MAX as u64) as i64)
       } else {
           None
       };
       let _ = win.set_badge_count(badge);
       ```
2. **主窗口全生命周期三处同步 + Windows 任务栏异步重建补刷（`apps/desktop/src/tray.rs`）**：
   - 因 `tao-0.37.3` 未监听 Windows `TaskbarButtonCreated` 消息且忽略 `SetOverlayIcon` 返回错误，当主窗口新建或从托盘 `win.hide()` 恢复 `win.show()` 时，`explorer.exe` 创建任务栏按钮为跨进程异步操作，紧随 `win.show()` 的单次立即调用可能早于任务栏按钮就绪而被静默丢弃。
   - **同步点 1（复用隐藏窗口重新显示，`tray.rs:376-384`）**：在 `win.show()` / `win.unminimize()` 之后先读取 `let current_unread = *self.tray_unread.lock().unwrap();`（立即释放锁）并调用 `crate::taskbar_badge::apply_window_unread_badge(&win, current_unread);`，随后在 `#[cfg(target_os = "windows")]` 调度一次轻量延迟补刷（250ms，`tauri::async_runtime::spawn` -> `app.run_on_main_thread`），重读**实时最新**的 `*coord.tray_unread.lock().unwrap()`（绝不复用过期捕获值），仅当主窗口仍可见（`win.is_visible().unwrap_or(false)`）时补调 `apply_window_unread_badge`；
   - **同步点 2（新建主窗口，`tray.rs:511-516`）**：将 `win.set_badge_count(...)` 替换为 `crate::taskbar_badge::apply_window_unread_badge(&win, current_unread);`，并同样在 `#[cfg(target_os = "windows")]` 调度 250ms 实时重读补刷，覆盖 `--background` 模式首次打开主窗口；
   - **同步点 3（实时未读变更，`tray.rs:637-644`）**：将 `win.set_badge_count(badge)` 替换为 `crate::taskbar_badge::apply_window_unread_badge(&win, total_unread);`。
   - 为避免在 `tray.rs` 重复代码，封装私有辅助函数 `schedule_windows_taskbar_badge_resync(app: &AppHandle, coord: Arc<TauriUiCoordinator>)`（`#[cfg(target_os = "windows")]`），使 `tray.rs` 净变动极小。
3. **单元测试与字形可读性核验（内嵌在 `apps/desktop/src/taskbar_badge.rs` `#[cfg(test)] mod tests`）**：
   - 验证 `badge_label` 边界：`0 -> None`、`1..=9 -> Digit(1..=9)`、`10 -> NinePlus`、`99 -> NinePlus`、`u64::MAX -> NinePlus`；
   - 验证 `render_taskbar_badge_rgba(0)` 返回 `None`；
   - 验证 `1..=9` 与 `10`/`99` 返回 `Some((rgba, 32, 32))`，长度恰为 `4096`；四角 `(0,0)/(31,0)/(0,31)/(31,31)` 完全透明（`alpha == 0`）；四象限外圆alpha对称；圆内存在大量纯红底像素与居中白色字形像素；所有白色像素严格落在安全内圆（`r <= 13.5`）内不被圆弧裁切；
   - **精确字形点阵断言**：逐像素核验 `1..=9` 与 `9+` 每个点阵格的中心采样点与声明的 `5×7`/`3×5` 笔画定义完全一致（防止镜像、错位、缺笔或残缺），且 `1..=9` 与 `9+` 全部 10 态渲染字节两两互不相同、`10` 与 `99` 完全一致；
   - Gate 4 验收时另生成 `32×32`（200% DPI）与 `16×16` 下采样（100% DPI）的本地 PNG 预览拼图（不提交仓库），由实现者与独立审查员肉眼核验 10 个数字/符号均清晰易辨。

## 五端对齐矩阵

| 端 | 处置状态 | 说明 |
|---|---|---|
| `Web` | `platform-exempt` | Web 浏览器端无操作系统任务栏图标叠加角标 API |
| `Desktop (macOS)` | `native-sync` | 统一经 `apps/desktop/src/taskbar_badge.rs::apply_window_unread_badge` 走 `win.set_badge_count`（并增加 `i64::MAX` 安全钳制），保持既有 macOS Dock 角标行为与托盘同步完全一致 |
| `Desktop (Windows)` | `native-sync` | 新增 `32×32` 红色圆形数字角标（`1–9` / `9+`、归零清除）经 `win.set_overlay_icon` 渲染至 Windows 任务栏图标，并覆盖新建窗口、实时未读变更与托盘恢复显示三处时机（含 250ms 实时重读补刷应对任务栏按钮异步创建） |
| `iOS` | `platform-exempt` | iOS 客户端未读角标由原生 iOS / APNs 独立管理，不共享 Rust `apps/desktop` 宿主 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 仅改动 Desktop 原生窗口角标渲染，不涉及 `apps/node/` 节点运行时 |

## 契约层增量 (delta-spec)

- `docs/specs/im/desktop-client.md`（锚点：`### Requirement: Desktop 主窗口保持既有 IM 业务权限、原生通知直达与按服务及账号隔离` 下的 `#### Scenario: 主窗口完整承载既有 IM 业务并支持原生通知直达`；并同步顶栏 `> 对齐: feat-1205`）：
  - **MODIFIED**：保留该 Scenario 既有全部条款，补充双端系统图标未读角标呈现细节：应用图标未读状态在 macOS 上经 Dock 数字角标呈现，在 Windows 上经任务栏叠加红色数字角标呈现（`1–9` 显示具体数字，`≥ 10` 显示 `9+`，未读归零时清除；主窗口首次打开与从系统托盘重新显示时同步应用当前未读角标），与系统托盘未读提示保持实时一致。

## 本次审查安排

- **桌面操作范围**：`托盘`（按 `docs/development/frontend-experience.md#桌面原生验收表` 规划；`review.md` 与 PR 均须逐端记录 `macOS WKWebView` 与 `Windows WebView2` 的 `托盘` 验收状态，若本地无 Windows 10/11 桌面环境须如实登记 `Windows WebView2` `缺口` 及原因，并在 PR 中明确带出）。

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1：Windows 任务栏角标渲染清晰度、全生命周期同步、异步补刷与双端桌面原生验收记录审查 | 1. `taskbar_badge.rs` 渲染的 `32×32` RGBA 位图是否在 `0` 返回 `None`、`1..=9` 与 `9+` 笔画完整清晰、偶数像素对齐适合 100%/200% DPI、无越界/裁切/panic，macOS 与 Windows 条件编译路径均无未使用代码告警；<br>2. `tray.rs` 新建主窗口、从托盘恢复显示主窗口、以及 `update_unread_badge` 三处是否全部同步更新角标、先释放锁再调窗口 API，且 Windows 250ms 补刷重读实时 `tray_unread` 并校验 `is_visible()`；<br>3. `docs/specs/im/desktop-client.md` delta-spec 锚点、五端对齐矩阵及 `review.md` 的《桌面原生验收表》（`桌面操作范围：托盘` 双端记录）是否准确合规且通过 `check_desktop_acceptance.py`。 | `change-code-review`（Gate 4） | 核查完整 git diff、`cargo test --manifest-path apps/desktop/Cargo.toml --lib taskbar_badge`、`cargo test --manifest-path apps/desktop/Cargo.toml --lib tray::tests`、`cargo check --manifest-path apps/desktop/Cargo.toml --tests`、渲染的 `32×32` & `16×16` 全 10 态 PNG 预览图肉眼核验、`check_source_size.py`、`check_platform_parity.py`、`docs_check.py`、`check_desktop_acceptance.py --base-ref origin/develop`。 |

**关键旅程录屏**：不需要（本单仅修改原生桌面 Rust 任务栏叠加图标绘制与平台调用，不涉及 Web/前端页面交互变动）。

## 风险与回退

- **风险 1**：Windows-only `#[cfg(target_os = "windows")]` 代码块在 macOS 本地不编译执行；须对照已核实的 Tauri 2.12.7 `Window::set_overlay_icon(&self, icon: Option<Image<'_>>) -> crate::Result<()>` 与 `tauri::image::Image::new_owned(Vec<u8>, u32, u32)` 精确签名编写，并在 `review.md` 与 PR 中如实记录 `Windows WebView2` `托盘` 实机缺口待 Windows CI/真机验证。
- **风险 2**：`tray.rs` 中若在持有 `self.tray_unread` 锁期间调用 Tauri 窗口 API 可能引发锁顺序风险；须先复制出 `u64` 值立即释放锁后再调用 `apply_window_unread_badge`。
- **回退**：改动仅涉及新增单文件 `apps/desktop/src/taskbar_badge.rs` 与 `tray.rs` 少量调用，可随时无副作用回退。

## 一次性部署迁移

无。

## Runbook for Reviewer

- Rust 角标与托盘测试：`cargo test --manifest-path apps/desktop/Cargo.toml --lib taskbar_badge` 及 `cargo test --manifest-path apps/desktop/Cargo.toml --lib tray::tests`
- Rust 全量编译检查：`cargo check --manifest-path apps/desktop/Cargo.toml --tests`
- 仓级门禁：`python3 scripts/check_source_size.py && python3 scripts/check_platform_parity.py && python3 scripts/docs_check.py && python3 scripts/check_desktop_acceptance.py --base-ref origin/develop`

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1` | Windows 任务栏红色数字角标渲染模块、异步补刷与主窗口全生命周期同步 | — | A | `apps/desktop/src/taskbar_badge.rs`（新建）、`apps/desktop/src/lib.rs`、`apps/desktop/src/tray.rs`、`docs/specs/im/desktop-client.md` | `[reviewer]` 1) `taskbar_badge.rs` 纯 Rust `32×32` 抗锯齿 RGBA 渲染覆盖 `0` / `1..=9` / `9+`（精确点阵断言、安全内圆无裁切、四角透明、10 态字形互异，且 `32×32` & `16×16` 预览图肉眼核验清晰），Windows 精确调用 `win.set_overlay_icon`、macOS 保持 `win.set_badge_count`；2) `tray.rs` 覆盖新建主窗口、托盘恢复显示与 `update_unread_badge` 三处时机，先释放锁再调窗口 API，且 Windows 新建/恢复带 250ms 实时重读补刷；3) `docs/specs/im/desktop-client.md` delta-spec 对齐且 `review.md` 完整记录《桌面原生验收表》（`桌面操作范围：托盘`）；`[worker]` `cargo test --lib`、`cargo check --tests`、`check_source_size.py`、`check_platform_parity.py`、`docs_check.py`、`check_desktop_acceptance.py` 全绿且独立审查 `Approved` |
