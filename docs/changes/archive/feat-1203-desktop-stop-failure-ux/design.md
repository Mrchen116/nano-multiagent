# feat-1203: 桌面端停止后台节点失败分流与无卡死交互 — 技术设计

## 整体思路

从底向上闭合 **Node 强停兜底 → Desktop Rust 结构化停止结果分流 → Desktop HTTP 可选契约扩展 → 团队切换器 UI 无卡死交互** 四层：

1. **Node 层兜底进程树回收（`apps/node/src/lifecycle.ts`）**：
   - `manageGateway(configPath, config, "stop")` 在 POSIX 优雅 `SIGTERM` 超时后、强杀兜底阶段，先核验 `(await processBirth(state.pid)) === state.process_start`，随后在 `try { await terminateRuntimeTree(state.pid); } catch {} finally { ... }` 中回收子进程树，并在 `finally` 内再次核验 `processBirth` 后始终对单进程 `state.pid` 补发 `process.kill(state.pid, "SIGKILL")`（忽略 `ESRCH`）。这样既回收 DSH/CLI 子树，又确保对非 PGID 首领的前台网关绝不残留 `SIGSTOP` 冻结进程。
2. **Desktop Rust 结构化停止结果（`apps/desktop/src/local_node.rs`、`apps/desktop/src/host_server/node_lifecycle.rs`）**：
   - 将 `stop_managed_node_for_storage_key()` 返回值从 `bool` 升级为带 `#[must_use]` 的结构化枚举 `StopManagedNodeOutcome`：
     - `Stopped`：无 `.desktop-active.json`、`not_bound`，或 `res.ok && res.body["running"].as_bool() != Some(true)`；
     - `ForeignOwner { message }`：`!res.ok && code == "foreign_owner"`；
     - `ConfigMismatch { message, config_path }`：`!res.ok && code == "gateway_config_mismatch"`；
     - `Failed { status, code, message }`：其他 `!res.ok`、命令执行失败/超时、bundle 缺失、`connection_dir` 失败、`spawn_blocking` join 失败，或 `res.ok && res.body["running"].as_bool() == Some(true)`。凡映射为 `Failed` 且原始状态码不在 `400..=599`（含 `running == true` 时的 `200`）统一归一为 `status: 500`、明确 `code`（如 `"node_stop_failed"` / `"local_admin_failed"`），防止 2xx 误入 `checked_json_response` 触发通用 500 包装错误。
   - **修正身份优先顺序**：`owner_id` 优先取当前登录会话 `session_owner_hint`（非空时），仅当工作区已登出（`session_owner_hint` 为 `None` 或空串）时回退 `parse_node_owner_id_from_config(&cfg_raw)`，确保同机换号登录后准确触发 `foreign_owner` 保护而非冒用磁盘配置账号停掉他人节点（同时完全保留已登出工作区的停止能力）。
   - `stop_managed_node_for_storage_key_async()` 与 `stop_solo_node_only()` 返回 `#[must_use] StopManagedNodeOutcome`；所有既有调用点（含 `server_switch.rs` L93/L283/L295 及 `local_im.rs` / `updater/` 涉及处）显式消费结果并对非 `Stopped` 记 `WARN` 日志。
3. **Desktop 宿主分流处置（`apps/desktop/src/host_server/workspaces.rs`、`server_switch.rs`）**：
   - **`action == "update"`（后台团队关 `keep_alive_in_background: Some(false)`）**：
     - 在调用 `cfg.update_workspace(...)` **之前**按规范化 key 读取原始 `prev_keep_alive`（兼容 `lan://`），先写入 `false` 防止 supervisor 在停止窗口竞态重拉，然后执行停止：
     - 若返回 `Stopped`：对 Solo 继续停 Solo IM & `disable_tailscale_serve_for_solo`，返回 `200` 快照；
     - 若返回 `ForeignOwner` / `ConfigMismatch` / `Failed`：**回滚 `keep_alive_in_background = prev_keep_alive` 并落盘 `host_config.json`**，绝不删除 `.desktop-active.json`，按对应状态码（`403` `foreign_owner` / `409` `gateway_config_mismatch` / 归一化 `status` `node_stop_failed`）返回结构化 `desktopHttpError` JSON `{ "code": ..., "detail": ... }`。
   - **`action == "remove"`（移除非当前远端团队，支持可选 `force: Option<bool>`）**：
     - 在停止前记录 `prev_keep_alive` 并临时置 `false` 防 supervisor 竞态重拉；
     - `force == Some(true)`：不执行停止、保留 `.desktop-active.json` 不删，校验 `target_key` 仍非当前前台空间后清理当前用户的会话/历史/侧栏/updater 与 `saved_workspaces`，返回 `200` 快照并附 `notice: Some("已从列表移除；残留的后台节点进程未被关闭，请手动处理")`；
     - `force != Some(true)`：调用 `stop_managed_node_for_storage_key_async()`，`.await` 返回后、删除任何状态前**复检 `target_key` 仍非当前前台空间**（防止并发切服后误删已切入前台的会话与 `.desktop-active.json`）：
       - `Stopped`：删除 `.desktop-active.json`，正常清理全部状态并返回 `200` 快照（`notice: None`）；
       - `ForeignOwner`：**绝不删除 `.desktop-active.json`**，正常清理当前用户会话/历史/侧栏/updater 与 `saved_workspaces`，返回 `200` 快照并附 `notice: Some("已从列表移除；未停止其他账号管理的本机节点")`；
       - `ConfigMismatch`：**绝不删除 `.desktop-active.json`**，正常清理当前用户会话/历史/侧栏/updater 与 `saved_workspaces`，返回 `200` 快照并附 `notice: Some("已从列表移除；未关闭独立运行的外部节点")`；
       - `Failed { message, .. }`：**回滚 `keep_alive_in_background = prev_keep_alive`**、**绝不删除 `.desktop-active.json` 或移除团队**，返回 `409` 标准 `desktopHttpError` JSON `{ "code": "workspace_node_stop_failed", "detail": message }`（沿用 `desktop-lan.tsx:182` 的错误码驱动约定，不新增冗余线上传输字段）。
   - **`server_switch.rs`**：全部 3 处停止调用（L93、L283 `stop_solo_node_only`、L295）对非 `Stopped` 记 `append_host_log(WARN)` 留痕，绝不静默吞错或删除 `.desktop-active.json`。
4. **向后兼容契约与前端无卡死交互（`desktop-http.ts`、`generated_desktop_http.rs`、`desktop-shell-protocol.json`、`desktop-workspace-switch-dialog.tsx`）**：
   - `packages/product-contracts/src/desktop-http.ts`：
     - `DesktopManageWorkspaceInput` 的 `remove` 分支新增可选 `force?: boolean`；
     - `desktopWorkspacesSnapshot` 新增可选 `notice: z.string().nullable().optional()`；
     - 运行 `pnpm exec tsx scripts/generate-desktop-http.ts --ack-shell-protocol` 同步 `apps/desktop/src/generated_desktop_http.rs` 与 `packages/product-contracts/src/desktop-shell-protocol.json`（纯向后兼容可选字段新增）。
   - **旧壳热更新兼容发送约束**：因 `ManageWorkspaceBody` 携带 `#[serde(deny_unknown_fields)]`，常规移除**必须省略 `force` 字段（严禁发送 `force: false`）**，仅在用户于 `workspace_node_stop_failed` 报错后点击「仍要从列表移除」时才发送 `{ action: "remove", storage_key, force: true }`。
   - **错误码驱动与中英文本地化（`desktop-workspace-switch-dialog.tsx`）**：
     - 依据 `err instanceof DesktopApiError` 的 `err.code` 映射自然中英文产品文案（`foreign_owner` → 「当前本机节点由其他账号管理，无法在此停止」；`gateway_config_mismatch` → 「检测到独立运行的外部节点，无法在此停止」；`workspace_node_stop_failed` → 「未能停止该团队的后台节点，请重试或选择强制从列表移除」），不直接裸露英文底层报错；
     - 关「后台保持节点在线」失败时，前端保持开关为「开启」并展示上述清晰提示，用户可直接重按重试；
     - 点「确认移除」返回 `err.code === "workspace_node_stop_failed"` 时，设置本地态 `forceRemoveEligible = true`，留在移除确认页：展示具体失败原因，主确认按钮文案变为「重试」，并在下方展示次要按钮「仍要从列表移除」（附明确说明「残留后台进程不会被关闭，需手动处理」），点击后发送 `{ action: "remove", storage_key, force: true }`；
     - **`notice` 挂载位置与状态复位**：将温和提示条（`role="status"`）挂载在 `!selected` 顶层区域（即在切换器列表视图以及**移除最后一个远端团队后立即切入 `showAddForm`（`adding === true`）视图时均保持可见**，不被 `!adding` 隐藏）；点击取消、按 `Esc`、切换选中团队、或关闭/重开弹窗时复位 `forceRemoveEligible = false`（切换团队或关闭/重开弹窗时同时清空旧 `notice`）。

## 五端对齐矩阵

| 端 | 处置状态 | 说明 |
|---|---|---|
| `Web` | `platform-exempt` | 多团队切换器与本机后台节点停止流程为 Desktop 宿主专属能力（`desktop-workspace-switch-dialog.tsx` 仅在 Desktop 壳内挂载），纯浏览器 Web 端无此界面 |
| `Desktop (macOS)` | `native-sync` | 更新 `apps/desktop/src/local_node.rs`、`host_server/{node_lifecycle,workspaces,server_switch}.rs`、`generated_desktop_http.rs` 及 `desktop-workspace-switch-dialog.tsx` |
| `Desktop (Windows)` | `native-sync` | 共享同一 Rust Desktop 宿主代码（`apps/desktop/src/*`）与前端组件 `desktop-workspace-switch-dialog.tsx`，同步覆盖 Windows 桌面端 |
| `iOS` | `platform-exempt` | iOS 客户端不托管本地节点，无多团队本机后台保活与节点停止流程 |
| `Node (macOS / Windows / Linux)` | `native-sync` | 更新 `apps/node/src/lifecycle.ts` POSIX 强停进程树回收及 `packages/product-contracts/src/desktop-http.ts` 可选字段 |

## 契约层增量 (delta-spec)

- `docs/specs/im/desktop-client.md`（锚点：`### Requirement: Desktop 支持多团队保存秒切、后台节点并发在线与跨团队轻量资产桥接` 下的 `#### Scenario: 已保存多团队一键秒切、单团队后台保活控制与退出全量回收`）：
  - **MODIFIED**：明确保留该 Scenario 内其余全部既有条款（团队展示、列表样式与按钮、当前团队切走停止、应用退出全量回收不留孤儿进程、热更新保护跨团队在途任务）；细化「关闭后台保活」与「移除非当前远端团队」中对受管节点停止结果的核验与归属分流：
    - 宿主必须核验 `local-admin stop` 的结构化成功态与非运行态（且有会话时以当前登录身份校验归属），绝不将 `403 foreign_owner`、`409 gateway_config_mismatch` 或停机失败误当成功并删除 `.desktop-active.json`；
    - 关闭后台保活若停止失败（含他人账号或外部独立配置节点），宿主回滚 `keep_alive_in_background` 并返回结构化错误，前端保持开关为开启并展示清晰本地化提示；
    - 移除非当前远端团队时，自管节点优雅停超时后自动强停（含子树回收），停止成功才删 `.desktop-active.json`；若节点属于其他账号或独立外部配置，宿主保留对方 `.desktop-active.json` 不停止进程并正常放行移除当前用户的快捷入口与会话，附温和提示 `notice`（含移除最后一个远端团队切入加入视图时仍可见）；仅自管节点极端停不掉时默认返回 `409 workspace_node_stop_failed` 回滚保活态、留在确认页提供「重试」与次要「仍要从列表移除（`force: true`，保留 `.desktop-active.json` 不删）」逃生口。

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1：Rust 宿主分流、协议兼容、真实隔离宿主界面体验与关键旅程审查 | 1. `StopManagedNodeOutcome` (`#[must_use]`) 与 `stop_managed_node_for_storage_key` 是否准确区分 `Stopped` / `ForeignOwner` / `ConfigMismatch` / `Failed`（含 200+`running:true` 归一 500）、优先用 `session_owner_hint` 且绝不误删他人/外部 `.desktop-active.json`；<br>2. `workspaces.rs` 在 `update (keep_alive=false)` 失败时是否回滚 `host_config.json`，在 `remove` 遇到 `ForeignOwner`/`ConfigMismatch` 时是否保留 `.desktop-active.json` 并放行附 `notice`，遇到 `Failed` 时是否回滚并返回 `409 workspace_node_stop_failed`、`force: true` 正常移除，且 `.await` 后复检非当前前台空间；`lifecycle.ts` POSIX 超时强停是否调用 `terminateRuntimeTree` 且非 PGID 首领不残留 `SIGSTOP`；<br>3. `desktop-http.ts` / `generated_desktop_http.rs` / `desktop-shell-protocol.json` 纯增量可选字段（常规移除省略 `force`）是否通过 `check:client-contracts` 与 `contract-inventory --check`；<br>4. 在隔离 Desktop 宿主（`--isolated-root <tmp> --headless-host --dev-repo-root <worktree>` + 可控模拟 `apps/node/lib/cli.js` 与真实渲染的切换器弹窗）中，失败回弹、移除失败重试+「仍要从列表移除」按钮层级、以及移除最后一个远端团队后 `notice` 提示条的视觉与交互是否清晰、无截断、无卡死。 | `change-code-review` + `product-journey-review` + `frontend-experience-review`（Gate 4） | 核查完整 git diff、Rust `cargo test`（`local_node` + `workspace_switch` 全分支集成测试）、Node `lifecycle.test.ts`、前端 Vitest (`desktop-multiworkspace-switcher.test.tsx`)、`check:client-contracts`、`contract-inventory --check`，以及在隔离 Desktop `--headless-host` 宿主上用真实 Playwright 驱动切换器弹窗实测关保活失败回弹、移除失败重试/强移、他人节点移除 `notice` 的截图与 1440×900 录屏原件。 |

**关键旅程录屏**: 需要录制（Gate 4 在最终受审版本启动隔离 Desktop `--headless-host` 宿主，使用 Playwright 在 `1440×900` 视口打开真实切换器弹窗录制并自看核验）。串联覆盖：① 关闭后台保活遇节点停止失败 → 开关回弹开启 + 中文报错提示；② 点击移除团队遇自管节点停不掉 → 留在移除确认页展示重试与次要「仍要从列表移除」逃生口 → 点击「仍要从列表移除」成功移除并展示顶部 `notice` 提示；③ 移除属于其他账号（`foreign_owner`）的远端团队 → 不卡死直接移除、`.desktop-active.json` 保留、顶部展示温和 `notice`（含切入加入视图仍可见）。录屏随最终回复交付，不提交仓库。

## 风险与回退

- **风险 1**：`packages/product-contracts/src/desktop-http.ts` 触发 `desktop-shell-protocol` 校验；本单仅新增可选请求字段 `force?: boolean`（常规移除省略不发）与可选响应字段 `notice?: string | null`，100% 向后兼容，须运行 `pnpm exec tsx scripts/generate-desktop-http.ts --ack-shell-protocol` 同步 `generated_desktop_http.rs` 与 `packages/product-contracts/src/desktop-shell-protocol.json`。
- **风险 2**：修改 `apps/node/src/lifecycle.ts` 的 POSIX 强停路径须覆盖非 PGID 首领回归测试，确保绝不残留 `SIGSTOP`。
- **回退**：改动边界清晰，无破坏性协议变更，可整包安全回退。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 Desktop 宿主（`--headless-host`） | `kill <desktop_pid>` 并清理 `/tmp/nano-feat-1203-*` | `cargo run --manifest-path apps/desktop/Cargo.toml -- --headless-host --isolated-root <tmp_root> --dev-repo-root <worktree>`（在 `<tmp_root>/desktop/` 预置 `host-config.json`、`sessions.json`，在 `<tmp_root>/nano/connections/<slug>/` 预置 `.desktop-active.json`、`config.yaml` 与可控模拟 `apps/node/lib/cli.js`） | 读取 `<tmp_root>/desktop/host-state.json` 中的 `port`、`reload_token` 与 `boot_nonce`；请求 `GET http://127.0.0.1:<port>/desktop/internal/status`（携带 `X-Crewden-Reload-Token: <reload_token>`）返回 `200`；Playwright 访问 `http://127.0.0.1:<port>/desktop/bootstrap?nonce=<boot_nonce>&next=/chat` 完成能力 Cookie 建联并打开切换器弹窗 |

- Rust 宿主与集成测试：`cargo test --manifest-path apps/desktop/Cargo.toml local_node` 与 `cargo test --manifest-path apps/desktop/Cargo.toml workspace_switch`
- Node 生命周期测试：`pnpm exec vitest run apps/node/tests/lifecycle.test.ts`
- 前端切换器测试：`cd src/IM/frontend && npx vitest run src/desktop/__tests__/desktop-multiworkspace-switcher.test.tsx`
- 契约门禁：`pnpm run check:client-contracts && pnpm exec tsx scripts/contract-inventory/index.ts --check`

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1` | Desktop 停止节点结构化结果分流、POSIX 子树强停与切换器无卡死交互 | — | A | `apps/node/src/lifecycle.ts`、`apps/node/tests/lifecycle.test.ts`、`packages/product-contracts/src/desktop-http.ts`、`packages/product-contracts/src/desktop-shell-protocol.json`、`apps/desktop/src/generated_desktop_http.rs`、`apps/desktop/src/local_node.rs`、`apps/desktop/src/local_im.rs`、`apps/desktop/src/updater/solo.rs`、`apps/desktop/src/updater/activation.rs`、`apps/desktop/src/host_server/node_lifecycle.rs`、`apps/desktop/src/host_server/workspaces.rs`、`apps/desktop/src/host_server/server_switch.rs`、`apps/desktop/src/local_node/tests.rs`、`apps/desktop/src/host_server/tests/workspace_switch.rs`、`src/IM/frontend/src/desktop/desktop-workspace-switch-dialog.tsx`、`src/IM/frontend/src/desktop/__tests__/desktop-multiworkspace-switcher.test.tsx`、`docs/specs/im/desktop-client.md` | `[reviewer]` 1) `StopManagedNodeOutcome` (`#[must_use]`) 正确区分 `Stopped`/`ForeignOwner`/`ConfigMismatch`/`Failed`（200+`running:true` 归一 500）并优先用 `session_owner_hint`；2) `update` 失败回滚 `keep_alive_in_background` 且不删 `.desktop-active.json`；3) `remove` 对 `ForeignOwner`/`ConfigMismatch` 保留 `.desktop-active.json` 放行附 `notice`，对 `Failed` 默认 409 `workspace_node_stop_failed` 回滚，`force: true` 成功移除并保留 `.desktop-active.json`；4) 真实隔离 Desktop 宿主界面与录屏核验回弹/重试/强移/`notice`（含移除最后团队切入加入视图）与中英文文案清晰；5) POSIX `manageGateway('stop')` 超时强停回收子树且非 PGID 首领不残留 `SIGSTOP`；`[worker]` Rust `cargo test`、Node/Frontend Vitest、`check:client-contracts`、`contract-inventory --check`、`docs-check`、`check_platform_parity.py`、真实隔离宿主截图与录屏全绿且独立审查 `Approved` |
