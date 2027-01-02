# feat-1219: Windows 任务栏新消息原生高亮提醒、托盘未读小红点与去 Desktop 后缀更名 — 技术设计

## 整体思路

围绕三个目标做精准、低风险、零升级破坏的最小根因改造：

### 1. Windows 任务栏高亮状态机、Win32 `FlashWindowEx` 分发与托盘无数字小红点

- **重构 `apps/desktop/src/taskbar_badge.rs`**：
  - 删除 32×32 点阵数字角标渲染与全部 `win.set_overlay_icon` 调用。
  - 引入跨平台无条件编译的纯状态机 `WindowsTaskbarAttentionTracker` 与动作枚举 `WindowsTaskbarAttentionAction { Noop, Highlight, Clear }`：
    - 内部状态：`last_unread: Option<u64>`（初始 `None`，确保冷启动与切换账号/服务后首次同步只建立基线，不为既有历史未读误闪）、`highlighted: bool`（初始 `false`）与 `zero_unread_alert: bool`（初始 `false`，用于总未读为 0 时静音 `@提及`/待决审批/管理员入队申请点亮托盘小红点）。
    - `on_unread_updated(&mut self, total_unread: u64, has_taskbar_button: bool, is_focused: bool) -> WindowsTaskbarAttentionAction`：
      - `let prev = self.last_unread; self.last_unread = Some(total_unread);`
      - 若 `total_unread > 0`：置 `self.zero_unread_alert = false`（由 `last_unread > 0` 接管托盘红点）；
      - 若 `prev` 为 `None`（本会话首次同步基线）：返回 `Noop`；
      - 若 `total_unread == 0`：仅在 **从正数真正归零**（`prev.is_some_and(|p| p > 0)`）时置 `self.zero_unread_alert = false`，并在 `self.highlighted` 为真时置 `false`、在 `has_taskbar_button` 为真时返回 `Clear`；当 `prev == Some(0) && total_unread == 0` 时**绝不**清除 `highlighted` 或 `zero_unread_alert`（保护静音 `@提及`/待决审批高亮与托盘红点不被无关 `0 -> 0` 会话更新误灭）；
      - 若 `prev.is_some_and(|p| total_unread > p)`：当 `has_taskbar_button && !is_focused && !self.highlighted` 时置 `self.highlighted = true` 并返回 `Highlight`，否则 `Noop`；
      - 其余（`0 < total_unread <= prev`）：返回 `Noop`。
    - `on_eligible_notification(&mut self, has_taskbar_button: bool, is_focused: bool) -> WindowsTaskbarAttentionAction`：
      - 若 `!is_focused` 且当前 `self.last_unread.unwrap_or(0) == 0`：置 `self.zero_unread_alert = true`（即使窗口处于 `--background` 或隐藏至托盘、`has_taskbar_button == false` 同样生效，确保托盘红点亮起）；
      - 若 `has_taskbar_button && !is_focused && !self.highlighted`：置 `self.highlighted = true` 并返回 `Highlight`，否则 `Noop`。
    - `on_window_focused(&mut self) -> WindowsTaskbarAttentionAction`：
      - 置 `self.zero_unread_alert = false`；若 `self.highlighted` 为真则置 `false` 并返回 `Clear`，否则 `Noop`。
    - `on_window_hidden(&mut self)`：置 `self.highlighted = false`（保留 `last_unread` 与 `zero_unread_alert`）。
    - `on_session_cleared(&mut self, has_taskbar_button: bool) -> WindowsTaskbarAttentionAction`：
      - 置 `self.last_unread = None`、`self.zero_unread_alert = false`；若 `self.highlighted` 为真则置 `false`，在 `has_taskbar_button` 为真时返回 `Clear`，否则 `Noop`。
    - `show_tray_unread_dot(&self) -> bool`：返回 `self.last_unread.unwrap_or(0) > 0 || self.zero_unread_alert`。
  - **直接调用 Win32 `FlashWindowEx`（绕过 `tao-0.37.3` `GetActiveWindow()` 提前返回限制）**：
    - `pub fn apply_windows_taskbar_attention(win: &tauri::Window, action: WindowsTaskbarAttentionAction)`：
      - `#[cfg(target_os = "windows")]`：`Highlight` 经 `win.hwnd()` 调用 `FlashWindowEx`（`FLASHW_TRAY, uCount = 4, dwTimeout = 0`，轻闪后保持 Windows 10/11 原生强调色/橙色高亮）；`Clear` 无条件调用 `FlashWindowEx`（`FLASHW_STOP, uCount = 0`）；`Noop` 直接返回。
      - `#[cfg(not(target_os = "windows"))]`：`let _ = (win, action);` 空操作（macOS 不弹跳 Dock 图标）。
    - `pub fn apply_macos_dock_badge(win: &tauri::Window, total_unread: u64)`：
      - `#[cfg(not(target_os = "windows"))]`：保持既有 `win.set_badge_count` 逻辑并钳制 `total_unread.min(i64::MAX as u64) as i64`。
      - `#[cfg(target_os = "windows")]`：`let _ = (win, total_unread);` 空操作。
  - **Windows 系统托盘无数字小红点合成器**：
    - `pub fn render_windows_tray_icon_rgba(base_png: &[u8], show_unread_dot: bool) -> Result<(Vec<u8>, u32, u32), String>`（跨平台无条件编译并单测）：解码 `base_png` 彩色品牌图标；`show_unread_dot == false` 返回原 RGBA；`show_unread_dot == true` 在右上角 `(0.78 * w, 0.22 * h)` 以 4×4 超采样抗锯齿绘制白色分隔外环（`r = 0.205 * min(w, h)`）与实心红点 `#F04438`（`r = 0.155 * min(w, h)`，不绘数字），经 Porter-Duff `source-over` 合成并保证零裁切。

### 2. 左键点击系统托盘图标直达最新未读会话与完整宿主接线

- **`NotificationCenterState` 最新未读路由追踪（`apps/desktop/src/notifications/unread.rs`）**：
  - `ConvSummaryEntry` 新增 `latest_route: Option<String>`、`last_unread_seq: u64` 与 `recency_key: String`（按 `last_message_at` → `updated_at` → `created_at` 提取）；`NotificationCenterState` 维护单调递增 `unread_seq: AtomicU64`。
  - 新增 `upsert_conversation_with_route(&self, item, route_override, ui)`（`pub fn upsert_conversation` 兼容委托传入 `None`）：
    - 未静音、非观察者会话未读数递增时分配新的 `last_unread_seq` 并写入安全归一化路由（优先 `route_override`，否则 `/chat/<cid>`）；未读归零时清空该条目的 `last_unread_seq` 与 `latest_route`。
    - `apply_hint_conversation_unread` 改为调用 `upsert_conversation_with_route(..., Some(&hint.target_route), ui)` 以保留群话题 `?thread=` 路由。
    - `on_message_created`（非 hint 旧路径）同样递增 `last_unread_seq`、设置 `/chat/<cid>` 并发射 `ui.update_unread_target(...)`。
    - `replace_conversations` 在锁定 `self.conversations` 时对仍未读的既有条目保留 `(last_unread_seq, latest_route)`（若 `row_unread > prev.unread` 或在非空重连中新增未读则推进 `last_unread_seq`），并以 `(last_unread_seq, recency_key, items.len() - idx, cid)` 作为确定性排序键选出最新未读会话路由并发射 `ui.update_unread_target(...)`。
    - `clear_conversations` 同步发射 `ui.update_unread_target(None)` 与 `ui.clear_unread_badge()`。
  - 新增只读查询 `pub fn has_unread_for_route(&self, route: &str) -> bool`：从 `/chat/<cid>` 提取会话 ID，检查该会话当前是否处于 `unread > 0 && !muted && !observer`（供 `deliver_os_notification` 精确区分普通未读会话与零未读提醒）。

- **`DesktopUiBridge` 与 `deliver_os_notification` 接线（`notifications/ui.rs`、`notifications/delivery.rs`）**：
  - `DesktopUiBridge` 扩展带默认实现的方法（保持全部既有 mock 零破坏）：
    - `fn clear_unread_badge(&self) { self.update_unread_badge(0); }`
    - `fn update_unread_target(&self, _latest_route: Option<&str>) {}`
    - `fn request_taskbar_attention(&self, _target_route: Option<&str>, _is_zero_unread_alert: bool) {}`
  - `deliver_os_notification` 在 `os_notification_center_allowed` 门控前经 `host.with_notification_session(active, || ...)` 调用：
    ```rust
    let is_zero_unread_alert = !host.notification_center.has_unread_for_route(&item.target_route);
    host.with_notification_session(active, || {
        host.ui_bridge
            .request_taskbar_attention(Some(item.target_route.as_str()), is_zero_unread_alert);
    });
    ```
    普通未静音消息（`is_zero_unread_alert == false`）由 `latest_unread_route` 权威管理，避免远端已读后 `pending_alert_route` 残留旧路由；静音 `@提及`、零未读待决审批或管理员入队申请（`is_zero_unread_alert == true`）仅在窗口未聚焦时记录 `pending_alert_route`。

- **`TauriUiCoordinator` 完整生命周期与锁安全（`apps/desktop/src/tray.rs`）**：
  - 跨平台状态字段：`latest_unread_route: Mutex<Option<String>>`、`pending_alert_route: Mutex<Option<String>>`（仅接受以 `/` 开头且非 `//` 的站内路由）。
  - Windows 专属字段（`#[cfg(target_os = "windows")]`，macOS 零 `dead_code` 告警）：
    - `taskbar_attention: Arc<Mutex<WindowsTaskbarAttentionTracker>>`
    - `tray_dot_shown: Arc<Mutex<bool>>`
  - 辅助函数 `#[cfg(target_os = "windows")] fn sync_windows_tray_icon_dot(tray_icon: Option<&TrayIcon>, dot_shown: &Mutex<bool>, show_dot: bool)`：
    - `tray_icon` 为 `None`（pre-`install_system_tray`）直接返回且不修改 `*dot_shown`；
    - 仅在 `*shown != show_dot` 时更新 `*shown = show_dot`、**立即释放锁**，再渲染并调用 `tray.set_icon(Some(img))`。
  - 全部 6 处 Windows 托盘红点同步点全覆盖：
    1. `install_system_tray`：读取 `taskbar_attention.lock().unwrap().show_tray_unread_dot()` 初始化图标与 `*tray_dot_shown`；
    2. `update_unread_badge`：更新 `tray_unread`、推进 `taskbar_attention`（含 pre-`bind_app` 与无窗口分支）、主线程同步 `apply_windows_taskbar_attention` 与 `sync_windows_tray_icon_dot`（macOS 同步 `apply_macos_dock_badge`）；
    3. `clear_unread_badge`：清零 `tray_unread`、`latest_unread_route`、`pending_alert_route`，主线程同步 `on_session_cleared` + `apply_windows_taskbar_attention` + `sync_windows_tray_icon_dot`（macOS 同步 `apply_macos_dock_badge(&win, 0)`）；
    4. `clear_session_navigation`：清零 `pending_route`、`current_route`、`latest_unread_route`、`pending_alert_route`，Windows 主线程同步 `on_session_cleared` + `apply_windows_taskbar_attention` + `sync_windows_tray_icon_dot`；
    5. `request_taskbar_attention(target_route, is_zero_unread_alert)`：
       - 跨平台处理 `pending_alert_route`：仅在 `is_zero_unread_alert` 且窗口未聚焦（主线程读实态；无窗口或 pre-`bind_app` 视为未聚焦）时写入归一化后的 `target_route`；
       - Windows 分支同时覆盖 `Some(win)`（真实 `(has_taskbar_button, is_focused)`）与 `None`（`--background` 尚无主窗口，按 `(false, false)` 推进 `on_eligible_notification` 点亮 `zero_unread_alert`），并调用 `sync_windows_tray_icon_dot`；
    6. `WindowEvent::Focused(true)` 与 `ensure_main_window`（复用窗口与新建窗口双分支）：清空 `pending_alert_route`，Windows 复位 `on_window_focused()`、应用 `Clear` 并调用 `sync_windows_tray_icon_dot`；此外 `update_current_route(route)` 在导航到与 `pending_alert_route` 一致的路由时同步清零 `pending_alert_route`。
  - 左键点击托盘图标（`TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. }`）：调用 `coord.take_tray_click_target_route()`（优先消费 `pending_alert_route`，否则取 `latest_unread_route`）并传给 `coord.ensure_main_window_or_report(tray.app_handle(), target.as_deref())`。

### 3. Windows 用户可见名称去 `Desktop` 后缀（统一为 `Crewden`）

| 文件 | 修改项 | 说明 |
|---|---|---|
| `packaging/desktop/windows/CrewdenDesktop.iss` | `AppName=Crewden`；`[Icons]` 快捷方式名改为 `{userprograms}\Crewden` 与 `{userdesktop}\Crewden`；`[InstallDelete]` 新增删除 `{userprograms}\Crewden Desktop.lnk` 与 `{userdesktop}\Crewden Desktop.lnk`；协议值 `URL:Crewden`；`[Messages]` 与 `[CustomMessages]` 英文/中文文案中 `Crewden Desktop` 改为 `Crewden` | 保持 `AppId`、`DefaultDirName`、`CrewdenDesktop.exe`、`OutputBaseFilename`、`Software\Crewden\Desktop`、`CrewdenDesktop` 自启键与 `work.crewden.desktop` AUMID 不变 |
| `apps/desktop/src/tray.rs` | `format_tray_tooltip` 与初始化 `.tooltip("Crewden")` 改为 `Crewden` / `Crewden（N 条未读）` / `Crewden (N unread)` | 与主窗口标题及托盘菜单状态行一致 |
| `apps/desktop/src/notifications/windows_notify.rs` | `proto_key` 默认值 `"URL:Crewden"` | 与 `.iss` 注册表协议说明一致 |
| `apps/desktop/src/config/diagnostics.rs` & `apps/desktop/src/config/paths.rs` | 报错文案与 Windows `MessageBoxW` / macOS `display alert` 标题改为 `Crewden` | 去除启动错误弹窗与存储位置报错中的 `Desktop` 后缀 |
| `apps/desktop/src/lib.rs` | 单实例启动竞争提示改为 `"另一个 Crewden 实例正在启动中，请稍候片刻重试。"` | 面向用户的中文提示去 `Desktop` |
| `apps/desktop/src/host_server/startup_page.rs` & `apps/desktop/ui-placeholder/index.html` | `<title>Crewden</title>`、`<span class="brand-name">crewden</span>`、`Starting Crewden…` | 首次启动准备页与占位页品牌名统一为 `Crewden` |
| `packaging/desktop/windows/DesktopGatewayHost.cs` | `MessageBox.Show(..., "Crewden", ...)` 与计划任务描述 `"Crewden update coordinator"` | 宿主确认弹窗标题与计划任务描述去 `Desktop` |
| `packaging/desktop/windows/smoke.ps1` & `tests/unit/test_desktop_packaging.py` | 快捷方式路径断言更新为 `Crewden.lnk`，并在 `smoke.ps1` 安装前预埋旧 `Crewden Desktop.lnk` 验证 `[InstallDelete]` 清理；在 `test_desktop_packaging.py` 新增 `AppName=Crewden` 与旧 `.lnk` 清理断言 | 锁定回归防护 |

## 五端对齐矩阵

| 端 | 处置状态 | 说明 | 下游验证投影 |
|---|---|---|---|
| `Web` | `platform-exempt` | Web 浏览器端无操作系统任务栏高亮与系统托盘图标 API，也不涉及 Windows 安装包与快捷方式命名 | 无需额外 Web 改动与测试 |
| `Desktop (macOS)` | `native-sync` | 保持既有 `win.set_badge_count` Dock 数字角标与单色模板菜单栏图标不变（经 `apply_macos_dock_badge` 分发，不触发 Dock 弹跳）；同步支持托盘 tooltip/启动准备页/原生错误弹窗统一为 `Crewden` 及左键点击托盘直达最新未读会话 | macOS CI 编译 + `cargo test --lib` 验证 `#[cfg(not(target_os = "windows"))]` 零告警 |
| `Desktop (Windows)` | `native-sync` | 移除任务栏红色数字叠加角标（`set_overlay_icon`），改为基于 Win32 `FlashWindowEx`（`FLASHW_TRAY` / `FLASHW_STOP`）的原生任务栏高亮及熄灭机制；系统托盘彩色图标新增右上角无数字抗锯齿未读小红点，左键点击托盘直达最新未读会话；安装器 `AppName`、桌面/开始菜单快捷方式（含旧 `.lnk` 升级清理）、托盘提示、协议说明、弹窗与启动页统一去 `Desktop` 后缀为 `Crewden` | Windows 本机 `cargo test` + `pytest tests/unit/test_desktop_packaging.py` + Windows 端到端实机验证（任务栏高亮 + 托盘红点 + 点击直达未读会话）+ Windows CI 打包与 `smoke.ps1` |
| `iOS` | `platform-exempt` | 原生 iOS 客户端未读角标与应用显示名由 iOS bundle 与 APNs 独立管理，不共享 Rust `apps/desktop` 宿主或 Windows 安装包 | 无需额外 iOS 改动与测试 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 仅改动 Desktop 原生窗口提醒、托盘/弹窗文案与 Windows 安装包元信息，不涉及 `apps/node/` 节点运行时行为 | 无需额外 Node 改动与测试 |

## 契约层增量 (delta-spec)

- `docs/specs/im/desktop-client.md`（并同步顶栏 `> 对齐: feat-1219`）：
  1. 锚点：`### Requirement: Desktop 客户端支持零命令行首次接入与已有后台节点平滑接管` 下的 `#### Scenario: Windows 安装向导默认勾选桌面快捷方式并支持运行中平滑覆盖升级`
     - **MODIFIED**：补充 Windows 应用显示名称与快捷方式契约——安装器注册的应用名称、开始菜单与桌面快捷方式及托盘悬停提示统一展示为 `Crewden`（不附带 `Desktop` 后缀），且旧版覆盖升级时自动清理遗留的 `Crewden Desktop.lnk` 快捷方式同时完整保留原安装目录、节点身份与升级兼容标识。
  2. 锚点：`### Requirement: Desktop 主窗口保持既有 IM 业务权限、原生通知直达与按服务及账号隔离` 下的 `#### Scenario: 主窗口完整承载既有 IM 业务并支持原生通知直达`
     - **MODIFIED**：将 Windows 任务栏未读呈现由「任务栏叠加红色数字角标（`1–9` / `9+`）」更新为「不再叠加红点或数字角标，改为在主窗口拥有任务栏图标且未聚焦（含最小化与后台遮挡）时，收到新未读消息、静音会话 `@提及` 或待决审批等符合提醒资格的事件后触发 Windows 原生任务栏高亮，并在切回聚焦主窗口、未读从正数归零或切换账号/服务退出登录时自动熄灭；冷启动与切服首次同步建立基线、重连同值同步或已高亮态不重复闪动」，同时新增 Windows 系统托盘无数字红点提示（有未读或后台零未读提醒时在彩色托盘图标右上角呈现极简红点，归零/聚焦清除后恢复原图）与左键点击托盘图标直达最新未读会话（无未读时停在原页，读完最新会话自动回退至次新未读会话），并保留 macOS Dock 数字角标与双端系统托盘实时未读提示。

## 本次审查安排

- 桌面操作范围：托盘、通知、系统确认、外链与协议

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1：Windows 任务栏高亮、托盘小红点、点击直达未读会话与去 Desktop 更名审查 | 1. `taskbar_badge.rs` 状态机与红点合成器是否精确覆盖冷启动/切服基线、未读递增/不变/归零、零未读提醒（含 `--background` 无主窗口态）点亮托盘红点且不被 `0 -> 0` 误清、6 处红点同步点与零裁切红点像素断言，且无 `set_overlay_icon` 残留；<br>2. `notifications/unread.rs` 与 `tray.rs` 是否正确追踪最新未读路由、重连保留排序与 `?thread=`、已读自动回退次新未读、仅对零未读提醒写入 `pending_alert_route` 并在聚焦/点击/同路由/切号时清除、macOS 条件编译零告警且不持锁调 Win32/Tauri API；<br>3. `CrewdenDesktop.iss` 与宿主更名完整性及升级向后兼容性；<br>4. `docs/specs/im/desktop-client.md` delta-spec、五端矩阵及《桌面原生验收表》准确合规并通过全部仓级门禁。 | `change-code-review`（Gate 4） | 核查完整 git diff、Windows 本机 `cargo test`、`pytest tests/unit/test_desktop_packaging.py`、Windows 实时端到端 GUI 截屏与路由直达验证，以及全部仓级门禁。 |

**关键旅程录屏**：不需要（本单修改桌面原生任务栏提醒、托盘图标/点击跳转与安装包名称，已提供逐阶段真实桌面截屏与日志证据）。

## 风险与回退

- **风险 1**：旧版覆盖升级残留 `Crewden Desktop.lnk`。已通过 `[InstallDelete]` 与 `smoke.ps1` / `test_desktop_packaging.py` 锁定。
- **风险 2**：托盘点击残留过期提醒路由导致跳转到已读会话。仅对零未读提醒记录 `pending_alert_route`，普通未读会话由 `NotificationCenterState` 实时维护并随跨端已读自动回退/清零。
- **风险 3**：锁顺序隐患。强制短临界区释放 `taskbar_attention` / `tray_dot_shown` / `attention` / `app_handle` 锁后再调 Win32 或 Tauri 托盘/窗口 API。
- **回退**：改动聚焦于桌面宿主通知/托盘模块与 Windows 安装脚本，可整单无副作用回退。

## 一次性部署迁移

无。

## Runbook for Reviewer

- Rust 桌面单测：`cargo test --manifest-path apps/desktop/Cargo.toml --lib taskbar_badge`、`cargo test --manifest-path apps/desktop/Cargo.toml --lib tray::tests`、`cargo test --manifest-path apps/desktop/Cargo.toml --lib notifications`
- Rust 全量编译检查：`cargo check --manifest-path apps/desktop/Cargo.toml --tests`
- 打包契约单测：`pytest tests/unit/test_desktop_packaging.py`
- 仓级门禁：`python scripts/check_source_size.py`、`python scripts/check_platform_parity.py`、`python scripts/check_desktop_acceptance.py --base-ref origin/develop`、`python scripts/check_change_unit_archived.py --base-ref origin/develop`
