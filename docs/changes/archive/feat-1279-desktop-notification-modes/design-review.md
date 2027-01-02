# feat-1279-desktop-notification-modes: Design Review

## Round 1

- **Reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer`)
- **Reviewed Commit**: `e822b51d8230b9cc61a4d95906a73c811049fe11`
- **Mode**: `full`
- **Findings**:
  - `R1-C1` (CRITICAL): `Runbook for Reviewer` 写为 `无常驻服务`，缺少隔离启动真实 Windows Desktop (`crewden-desktop.exe`) 与 Vite 预览的启停/健康检查/实测步骤。
  - `R1-W1` (WARNING): macOS 菜单栏红点两步 `set_icon` + `set_icon_as_template` 会在深色菜单栏闪黑，且缺少 `install_system_tray` 冷启动初始红点与全部 6 处 `tray.rs` 同步点闭合说明。
  - `R1-W2` (WARNING): 未挂载 `/settings/general` 时托盘切换会产生陈旧状态，且缺少托盘落盘失败勾选回滚与前端控件/落点/报错/旧壳降级交互契约。
  - `R1-W3` (WARNING): 新增可见设置卡片与交互流程但将 `关键旅程录屏` 标为 `不录`。
  - `R1-W4` (WARNING): 遗漏 `packages/product-contracts/src/window-bridge.ts`、`PUT /desktop/v1/notifications/preferences` 的 `toggle_pause` 边界模糊、缺少 `last_active_notification_popup_mode` 读时归一化、且 `desktop-client.md` delta-spec 未覆盖 line 120 清零撤回子句。

### Verdict

`Changes Requested`

## Round 2

- **Reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer`)
- **Reviewed Commit**: `f571a96e62d0436a805e0e6597b602580f6bec4d` (`pre_fix_head`: `e822b51d8230b9cc61a4d95906a73c811049fe11`)
- **Mode**: `delta` + `closure`
- **Closure Verification**:
  - `R1-C1`: **closed** — 补齐 Windows Desktop 隔离启动/健康检查/`--stop` 及 Playwright 预览启停命令与实测路径。
  - `R1-W1`: **closed** — 改用 Tauri 2.12.7 原子接口 `TrayIcon::set_icon_with_as_template` 并闭合冷启动及全部 7 处同步路径。
  - `R1-W2`: **closed** — 明确全局缓存 `__CREWDEN_NOTIFICATION_PREFS__` + 事件 + 挂载水合、托盘失败回滚勾选态、设置页落点/3 选 1 单选组/报错与旧壳降级。
  - `R1-W3`: **closed** — 明确录制 `/settings/general` 1280×840 关键旅程 Playwright MP4。
  - `R1-W4`: **closed** — 纳入 `window-bridge.ts`、`PUT` 仅收紧为 `{ popup_mode }`、读时归一化 `last_active_notification_popup_mode`、delta-spec 同步覆盖 line 119 与 line 120。
  - 0 CRITICAL / 0 WARNING / 0 INFO。

### Verdict

`Approved`
