# Review — bugfix-1233-desktop-zero-unread-alert-dismiss

- Reviewed HEAD: `dfd679a3fc1997d129eae915bf02e9a9491b5ce9`
- Validated At: `dfd679a3fc1997d129eae915bf02e9a9491b5ce9`
- Base: `origin/develop`
- 整体结论: Approved

## 审查结果

| 检查项 | 判断 | 说明与证据 |
|---|---|---|
| 根因修复与状态机自审（R3-05） | pass | `ZeroUnreadAlertLedger` 在 `apps/desktop/src/taskbar_badge.rs` 维护有序活跃零未读提醒，复用 `DeliveredNotificationMeta` 与 `DismissFilter::matches`；`dismiss_notifications` 在 `os_notification_center_allowed` 之前对称调用 `host.ui_bridge.dismiss_taskbar_attention(&filter)`；`TauriUiCoordinator` 移除单标量 `pending_alert_route` 并统一收口至跨平台 `taskbar_attention`（`tray.rs` 从 1549 行净减至 1528 行，未触及显示缩放逻辑）。 |
| Desktop Notifications 单元测试 | pass | `cargo test --manifest-path apps/desktop/Cargo.toml --lib notifications`：35 passed, 0 failed（含 `deliver_os_notification_requests_taskbar_attention_only_for_active_session_and_clear_uses_clear_hook` 与 `end_to_end_zero_unread_approval_and_muted_mention_dismiss_through_tauri_coordinator`）。 |
| Desktop Tray 单元测试 | pass | `cargo test --manifest-path apps/desktop/Cargo.toml --lib tray`：11 passed, 0 failed（含 `tray_coordinator_dismisses_zero_unread_alerts_selectively_and_updates_dot` 与 `tray_click_target_route_prefers_pending_alert_falls_back_to_latest_unread_and_clears_on_session_reset`）。 |
| Desktop Taskbar Badge 单元测试 | pass | `cargo test --manifest-path apps/desktop/Cargo.toml --lib taskbar_badge`：8 passed, 0 failed（覆盖审批远端处理灭点并 `FLASHW_STOP`、多提醒回退至剩余提醒、静音已读/隐藏与加入申请清空、正未读>0 保持红点及跨会话/跨 scope 隔离）。 |
| 仓库治理与源码体积门禁 | pass | `check_source_size.py`（阻断 0 份，`tray.rs` 1549 -> 1528 行）、`check_change_unit_archived.py` 与 `check_platform_parity.py` 全部通过。 |

## 桌面原生验收表

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 托盘 | macOS WKWebView | 不涉及 | `dfd679a3f` | 无 | macOS 状态栏未实现 Windows 托盘红点，仅保留跨平台 `ZeroUnreadAlertLedger` 跳转路由对账 | `apps/desktop/src/tray.rs` 仅在 `#[cfg(target_os = "windows")]` 维护 `tray_dot_shown`，macOS 侧无托盘红点逻辑，且已完成跨平台条件编译与 Rust 单测审查 |
| 托盘 | Windows WebView2 | 缺口 | `dfd679a3f` | 异端处理审批或已读静音会话后左键点击 Windows 托盘图标 | 尚未在安装包双设备真机场景实测系统托盘红点熄灭与点击跳转；已在 Windows Rust `TauriUiCoordinator` 端到端单测覆盖 | 已通过 Windows 宿主 `cargo test --lib tray`（11/11）与 `taskbar_badge`（8/8）及独立代码审查；真实多设备托盘图标点亮/熄灭待真机安装版验收补齐 |
| 通知 | macOS WKWebView | 缺口 | `dfd679a3f` | 异端处理审批或已读静音会话触发 `dismiss_notifications` | 尚未在 macOS 真机通知中心实测 Toast 撤回与窗口激活联动；已在 `notifications` 跨平台单测覆盖 | 当前执行环境为 Windows，无法运行 macOS 原生通知中心；`cargo test --lib notifications`（35/35）与 `#[cfg(not(target_os = "windows"))]` 静态审查已通过 |
| 通知 | Windows WebView2 | 缺口 | `dfd679a3f` | 异端处理审批或已读静音会话触发 `dismiss_notifications` 与 `FLASHW_STOP` | 尚未在真机安装包场景实测 Windows Toast 撤回与任务栏闪烁停止；已在 Windows Rust 单元测试完整验证状态机 | 已通过 `cargo test --lib notifications`（35/35）与 `taskbar_badge`（8/8）；真实 Windows 通知中心与任务栏 `FlashWindowEx` 视觉表现待安装版真机复验 |

## 流程收口

- 总评: Approved
- 开放问题: 无
- 归档状态: 已归档至 `docs/changes/archive/bugfix-1233-desktop-zero-unread-alert-dismiss/`
