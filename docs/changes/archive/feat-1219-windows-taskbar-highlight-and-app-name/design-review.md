# feat-1219 Gate 2 独立设计审查记录

## Round 1
- **结论**：`Changes Requested`（3 CRITICAL / 2 WARNING / 2 NOTE）
- **核心修订项**：
  - `R1-C1`：`on_unread_updated` 仅在未读从正数真正归零（`prev > 0 && total_unread == 0`）时发射 `Clear`，避免零未读下静音 `@提及`/待决审批触发的高亮被后续 `0 -> 0` 的会话更新误清；新增 `on_session_cleared` 并在会话清理时无条件清除高亮。
  - `R1-C2`：`last_unread` 改为 `Option<u64>`（初始 `None`），通过 `DesktopUiBridge::clear_unread_badge` 区分会话清零与正常更新，使冷启动与切号/切服后的首次同步仅建立基线而不为历史未读误闪。
  - `R1-C3`：Windows 端改为经 `win.hwnd()` 直接调用 Win32 `FlashWindowEx`（`FLASHW_TRAY, 4` / 无条件 `FLASHW_STOP, 0`），绕过 `tao-0.37.3` 对活跃窗口提前返回导致 `FLASHW_STOP` 不执行的缺陷，并在 `ensure_main_window` 复用窗口路径实际应用 `on_window_focused()` 返回的 `Clear`。
  - `R1-W1`：`deliver_os_notification` 中 `request_taskbar_attention()` 包裹在 `host.with_notification_session(active, || ...)` 内，防止切服/切号迟到事件误亮当前会话任务栏。
  - `R1-W2`：`TauriUiCoordinator` 使用 `#[cfg(target_os = "windows")] taskbar_attention: Arc<Mutex<WindowsTaskbarAttentionTracker>>`，覆盖 pre-`bind_app` 基线推进、无嵌套锁与跨平台零编译告警。
  - `R1-N1`/`R1-N2`：补充清理 `paths.rs:14` 与 `DesktopGatewayHost.cs:564`、`smoke.ps1` 预埋旧 `.lnk` 验证、`design.md` 五端矩阵补齐第 4 列并规范 `桌面操作范围` 格式。

## Round 2

### Verdict
**Approved** — `0 CRITICAL / 0 WARNING`

- **独立审查员**：`d6c6d195-fab3-40a4-a758-fac1706fa474`
- **核验结果**：`R1-C1`、`R1-C2`、`R1-C3`、`R1-W1`、`R1-W2` 及 `R1-N1`/`R1-N2` 全部 `closed`，放行进入 `M1` 实施阶段。

## Round 3 (Tray Dot & Click-to-Latest-Unread Addendum)
- **结论**：`Changes Requested`（2 CRITICAL / 2 WARNING）
- **核心修订项**：
  - `R3-C1`：普通未读会话统一由 `NotificationCenterState::update_unread_target` 维护并随跨端已读自动回退/清零；`pending_alert_route` 仅在窗口未聚焦且属于零未读提醒（`!has_unread_for_route`）时写入，并在点击消费、窗口聚焦、导航至同路由或会话清理时清除，杜绝跳转已读会话。
  - `R3-C2`：`request_taskbar_attention` 补齐 `--background` 无主窗口分支（按 `(false, false)` 置 `zero_unread_alert = true` 并刷新托盘红点）；明确 `Some(0) -> 0` 不清除 `zero_unread_alert`；覆盖全部 6 处 Windows 托盘红点同步点。
  - `R3-W1`：`replace_conversations` 重连时保留既有未读条目的 `(last_unread_seq, latest_route)`，按 `last_message_at -> updated_at -> created_at` 与列表倒序下标确定性排序；`apply_hint_conversation_unread`、`on_message_created`、`clear_conversations` 全部发射 `update_unread_target`。
  - `R3-W2`：整理 `design.md` 章节结构并保持 `pending_alert_route` 跨平台一致、Windows 专属字段严格 `#[cfg(target_os = "windows")]` 门控且 `sync_windows_tray_icon_dot` 释放锁后再调 `tray.set_icon`。

## Round 4 (Addendum Sign-Off)

### Verdict
**Approved** — `0 CRITICAL / 0 WARNING`

- **独立审查员**：`d6c6d195-fab3-40a4-a758-fac1706fa474`
- **核验结果**：`R3-C1`、`R3-C2`、`R3-W1`、`R3-W2` 全部 `closed`，放行进入补充实施阶段。
