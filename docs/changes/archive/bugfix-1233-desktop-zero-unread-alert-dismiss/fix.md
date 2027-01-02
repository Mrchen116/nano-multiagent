# bugfix-1233-desktop-zero-unread-alert-dismiss

## 1. 背景与问题（R3-05）

桌面端在未读总数为 0 时收到零未读提醒（待确认的工具权限审批 `permission.request`、静音会话 `@mention`、或管理员团队加入申请 `join_request`），如果该事项随后在另一台设备被处理、阅读或清空，桌面端会出现托盘红点常亮、Windows 任务栏持续闪烁（`FLASHW_TRAY`），且左键点击托盘仍跳往已处理/已读目标路由的残留状态。根因如下：

1. **零未读提醒缺少结构化活跃账本**：`apps/desktop/src/tray.rs` 与 `apps/desktop/src/taskbar_badge.rs` 仅维护单个标量 `pending_alert_route: Option<String>` 和无上下文布尔值 `zero_unread_alert: bool`；为避免无关 `0 -> 0` 会话更新误灭红点，`on_unread_updated(0)` 不会清零该标志，但也没有办法按具体事件元数据定向撤回。
2. **远端撤回链路未通知 UI 桥接层**：`apps/desktop/src/notifications/delivery.rs` 的 `dismiss_notifications` 在收到远端审批处理（`permission.submitted` / `permission.resolved` / `message.completed` / `relay.failed` / `message.discarded`）、静音会话已读/隐藏（`conversation.read` / `conversation.updated` / `message.receipts_changed` / `/im/v1/sync` / `conversation.hidden`）或加入申请清空（`DismissFilter::JoinRequests`）时，只撤回了 OS 通知中心横幅，从未回调 `host.ui_bridge` 更新托盘与任务栏提醒状态。

## 2. 根因修复方案

1. **在 `apps/desktop/src/taskbar_badge.rs` 引入有序活跃零未读提醒账本 `ZeroUnreadAlertLedger`**：
   - 复用 `apps/desktop/src/notifications/dismiss.rs` 的 `DeliveredNotificationMeta`（含 `scope`、`route`、`kind`、`request_id`、`permission_tag`）与 `DismissFilter::matches`，替代单标量 `pending_alert_route` 与无上下文 `zero_unread_alert`。
   - 新到达的零未读提醒按 `(scope, request_id)` 或 `(scope, route, kind)` 去重并追加到队尾，保证最新活跃提醒优先作为托盘左键点击目标。
   - 收到 `DismissFilter` 时调用 `on_notifications_dismissed(&filter, has_taskbar_button)` 精准移除匹配条目：
     - 若仍有其他未处理零未读提醒，红点保持点亮且托盘点击目标回落到最新剩余提醒；
     - 若账本清空，调用 `on_zero_unread_alerts_cleared` 在 `last_unread == 0 && highlighted` 时返回 `WindowsTaskbarAttentionAction::Clear`（触发 `FLASHW_STOP`）并刷新 Windows 托盘红点；若正常未读 `> 0` 则保持红点与高亮不误灭。
   - 窗口聚焦、直接访问目标路由、点击消费托盘目标、会话切换/登出及正未读归零均与账本统一对账；正常未读 `> 0 -> 0` 时若仍有未处理零未读提醒，不会误清残留提醒。
2. **扩展 `DesktopUiBridge` 并对称接入 `delivery.rs` 与 `tray.rs`**：
   - `apps/desktop/src/notifications/ui.rs` 中 `request_taskbar_attention` 传入 `Option<&DeliveredNotificationMeta>`，并新增 `dismiss_taskbar_attention(&self, _filter: &DismissFilter)` 默认空实现与 `NoopUiBridge` 记录字段。
   - `apps/desktop/src/notifications/delivery.rs` 在 `deliver_os_notification` 构造并透传 `DeliveredNotificationMeta`，在 `dismiss_notifications` 中于 `os_notification_center_allowed` 早返回**之前**对称调用 `host.with_notification_session(active, || host.ui_bridge.dismiss_taskbar_attention(&filter))`。
   - `apps/desktop/src/tray.rs` 将 `TauriUiCoordinator` 统一收口到跨平台 `taskbar_attention` 状态机，移除独立的 `pending_alert_route` 并接入 `dismiss_taskbar_attention`，保持 `tray.rs` 净行数缩减且不触及显示缩放逻辑。

## 3. 验证计划

- 单元测试与端到端链路测试（`apps/desktop/src/taskbar_badge_tests.rs`、`apps/desktop/src/tray_tests.rs`、`apps/desktop/src/notifications/unread_tests.rs`）：
  - `cargo test --manifest-path apps/desktop/Cargo.toml --lib notifications`
  - `cargo test --manifest-path apps/desktop/Cargo.toml --lib tray`
  - `cargo test --manifest-path apps/desktop/Cargo.toml --lib taskbar_badge`
- 仓库门禁：
  - `python scripts/check_source_size.py --base origin/develop --head HEAD`
  - `python scripts/check_change_unit_archived.py --base-ref origin/develop --head-ref unit/bugfix-1233-desktop-zero-unread-alert-dismiss`
  - `python scripts/check_platform_parity.py --base-ref origin/develop --head-ref unit/bugfix-1233-desktop-zero-unread-alert-dismiss`

Platform-Parity-Exempt: 仅修复桌面端（macOS/Windows）托盘与 Windows 任务栏零未读提醒的撤回对账逻辑，Web 浏览器端与原生 iOS 无桌面系统托盘红点或 Win32 FlashWindowEx 状态机
