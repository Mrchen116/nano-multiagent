# feat-1203: 桌面端停止后台节点失败分流、防误删托管标记与无卡死交互

## 原始需求与澄清记录

- **原始问题来源**：Windows/架构缺陷校对项 `DEC-04`（外部报告 02：`local_node.rs` 将结构化停止失败 `Ok({ok:false})` 当成功并删除 `.desktop-active.json`）。
- **用户原话（澄清与拍板）**：
  - 用户：「如果是这样的体验，用户会不会觉得很困惑？就是他想那么干，但是又没办法，就是卡死了这感觉。」
  - Agent 提出按进程归属分流方案：自管进程自动「先优雅停 → 超时自动强停（含子树回收）」（99% 场景一键完成、不卡死；仅极端系统级失败才提示重试并在移除时提供「仍要从列表移除」逃生口）；他人账号（`foreign_owner`）或独立外部配置（`gateway_config_mismatch`）节点绝不强杀也不删对方 `.desktop-active.json`，移除快捷入口正常放行并附温和提示、关闭后台在线明确提示由其他账号管理。
  - 用户：「OK，继续下一个问题。」（拍板确认）

## 现状与根因

1. **吞掉结构化停止失败**：`apps/desktop/src/local_node.rs::stop_managed_node_for_storage_key()` 对 `run_local_admin_sync(...)` 直接调用 `.is_ok()`，将 `Ok(LocalAdminResult { ok: false, status: 403/409/500, body })` 全部误判为成功 `true`。
2. **身份传递掩盖 `foreign_owner`**：`local_node.rs:129` 优先读取磁盘 `config.yaml` 里的 `user_id` 而非当前已登录会话的 `session_owner_hint`，当同机切换不同账号登录同一团队时可能绕过 `foreign_owner` 检查。
3. **无条件删除 `.desktop-active.json`**：`apps/desktop/src/host_server/workspaces.rs` 在 `remove` 分支丢弃停止结果并无条件删除 `.desktop-active.json`，且在 `update (keep_alive_in_background=false)` 分支先落盘关闭开关再忽略停止失败，导致：① 残留未退出进程失控；② 误删他人账号或独立运行节点的托管标记；③ UI 上开关显示关闭但后台进程仍在跑。
4. **POSIX `manageGateway('stop')` 超时强停未回收子进程树**：与 `stopForDesktopExit` 相比，普通 `manageGateway('stop')` 超时后仅 `kill(pid, 'SIGKILL')`，未通过 `terminateRuntimeTree(pid)` 一并清理子进程树。

## 需求与验收标准

### Requirement: 桌面端停止受管节点必须识别结构化结果并按归属分流，绝不误删他人/外部托管标记或让用户卡死

#### Scenario: 移除团队或关闭后台在线时，自管节点正常停止或优雅超时后自动强停
- **GIVEN** 某非当前前台团队在本机运行着归属当前用户的受管后台节点
- **WHEN** 用户在「切换团队 → 团队选项」关闭「后台保持节点在线」或点击「从这台电脑移除 → 确认移除」
- **THEN** 宿主先尝试优雅停止，超时后自动强停并回收该节点进程树；确认停止成功后：关闭保活保持关闭态并返回最新快照；移除团队清理 `.desktop-active.json`、本地会话、历史与工作区列表项

#### Scenario: 自管节点因极端异常（如权限拒绝/超时未退出）确实未能停止
- **GIVEN** 某非当前前台团队的自管后台节点执行停止后仍返回非 `foreign_owner` / 非 `gateway_config_mismatch` 的失败（或 `running: true`）
- **WHEN** 用户关闭「后台保持节点在线」
- **THEN** 宿主不删除 `.desktop-active.json`，自动将 `keep_alive_in_background` 回滚为关闭前状态并返回清晰错误；前端开关保持「开启」并在弹窗显示失败原因，用户可直接重试
- **WHEN** 用户点击「确认移除」（未强制）
- **THEN** 宿主不删除 `.desktop-active.json` 也不移除团队条目（并恢复原 `keep_alive_in_background`），返回 `409`（`code: "workspace_node_stop_failed"`）；前端停留在移除确认视图展示原因，提供「重试」与次要「仍要从列表移除」按钮（说明残留后台进程不会被关闭）；用户确认「仍要从列表移除」（`force: true`）后，宿主保留 `.desktop-active.json` 不删、移除当前用户的团队列表项与会话，并返回提示信息

#### Scenario: 节点属于其他账号（`foreign_owner`）或独立外部配置（`gateway_config_mismatch`）
- **GIVEN** 某非当前前台远端团队目录存在 `.desktop-active.json`，但该节点归属其他登录账号（`403 foreign_owner`）或被独立外部配置进程占用（`409 gateway_config_mismatch`）
- **WHEN** 用户点击「从这台电脑移除 → 确认移除」
- **THEN** 宿主绝不停止对方进程、**绝不删除 `.desktop-active.json`**，但**正常放行移除**当前用户的登录会话与团队快捷入口，并在返回快照的 `notice` 中提供温和提示（说明未停止其他账号/独立运行的本机节点），不卡死用户
- **WHEN** 用户关闭「后台保持节点在线」
- **THEN** 宿主绝不删除 `.desktop-active.json`、恢复 `keep_alive_in_background` 原值，并返回清晰错误（`403` / `409`），告知用户当前本机节点由其他账号或独立进程管理

## 范围与非目标

- **范围**：
  - `apps/desktop/src/local_node.rs`（`StopManagedNodeOutcome` 枚举、优先使用 `session_owner_hint` 校验身份、检查 `res.ok` 与 `running != Some(true)`）；
  - `apps/desktop/src/host_server/node_lifecycle.rs`、`apps/desktop/src/host_server/workspaces.rs`、`apps/desktop/src/host_server/server_switch.rs`；
  - `apps/node/src/lifecycle.ts`（`manageGateway('stop')` POSIX 超时强停回收进程树）；
  - `packages/product-contracts/src/desktop-http.ts`（仅增选填字段 `force?: boolean` 与 `notice?: string | null`）及生成文件 `apps/desktop/src/generated_desktop_http.rs`；
  - `src/IM/frontend/src/desktop/desktop-workspace-switch-dialog.tsx`（回弹报错、移除失败重试与「仍要从列表移除」逃生口、`notice` 轻提示）；
  - 同步更新 `docs/specs/im/desktop-client.md` 与 Rust / Node / Frontend 自动化测试。
- **非目标**：
  - 不改变退出应用（`stop_all_managed_local_nodes`）的全局收尾边界；
  - 不破坏 `desktop-http` 既有客户端兼容（只增加向后兼容的可选字段）。
