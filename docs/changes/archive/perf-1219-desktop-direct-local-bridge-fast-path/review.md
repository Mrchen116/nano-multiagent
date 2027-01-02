# Code Review — `perf-1219-desktop-direct-local-bridge-fast-path`

## 范围与版本

- **Change Unit**：`perf-1219-desktop-direct-local-bridge-fast-path`
- **受审分支**：`unit/perf-1219-desktop-direct-local-bridge-fast-path`（基线 `origin/develop`）
- **validated_at**：`e4934051e0ceb8deb89ff20ae11b73b7451487c1`
- **独立审查者**：Independent Code Reviewer（`590acf36-32bb-434a-96dc-66a837840b3a`）

## 整体结论

- **最终结论**：`Approved`

## 审查结果

| 维度 | 结果 | 说明 |
|---|---|---|
| 架构与跨端一致性 | Pass | Rust 宿主零业务规则复制；复用现有 Unix Domain Socket（macOS）与 Windows Named Pipe（Windows）通道；`local-bridge-streams.ts` 拆分保持所有轨迹/工作流帧与错误码不变；`sameCanonicalPath` 使用 `realpath` 与 `inspectGatewayStateConflict` 一致。 |
| 契约与生成物 | Pass | `desktop-local-wire.ts`、`render-desktop-local.ts`、`generated_desktop_local.rs` 与 `desktop-local-inventory.test.ts` 完全对齐；全部 6 个新增/提升的 `LocalBridgeMethod` 直接经 `write_local_bridge` 发送并校验精确 `LocalBridgeReply` 变体；`desktop-shell-protocol.json` 零变动。 |
| 安全与所有权边界 | Pass | 每个 RPC 均校验 `ownerId === this.options.ownerId()`；Rust 端在发帧前覆盖 `id`/`ownerId`/`method`；`local.inspect` 校验 `.desktop-active.json`、`.gateway-state.json` 的 PID 及非空规范化 `config_path`；`handle_local_inspect` 在 IPC 前后执行 `context_epoch` 409 守卫。 |
| 并发与错误处理 | Pass | `node_lifecycle_lock` 配合 `runtime_handle.block_on`（位于 `spawn_blocking`）无死锁；connect/write/read 共用单一 `timeout_at` 总 deadline；`handle_local_config` 前置校验入参、不重复执行 `apply_desktop_autostart_flag`、业务错或超时绝不静默重启；旧版 daemon 省略 `workers` 时不重放写操作 ACP CLI；`scheduledAtLoginEpoch` 与读后更新 `lastConfigMtimeMs` 消除缓存污染与粘性读错竞态。 |
| 测试覆盖与实测验证 | Pass | 无 Node CLI bundle 的 Axum 真实 IPC 集成测试 + Node Vitest 套件覆盖正常路径、业务错、`Timeout`/状态码映射、旧版 daemon 省略 `workers` 单次调用、`scheduled_at_login` 剥离、非法 `PUT /config` 拦截、`context_epoch` 409、外部 `autostart` 同步、`environment` 守卫以及 `config_path` 冲突。 |

## 问题与关闭

| 轮次 | 级别 | 问题摘要 | 处置与关闭 |
|---|---|---|---|
| Round 1 (`f76448c61`) | Blocking | 旧版 daemon 返回 `Ok` 但省略 `workers` 时，`handle_local_upsert_acp_worker` / `handle_local_delete_acp_worker` 会回退重放写操作 CLI（导致删除变 `404`） | 已在 `e4934051e` 修复：新增 `workers_from_bridge_result` 从 `worker_runtimes` 投影 `workers`，`Ok` 后永不回退重放 CLI，并补齐单次调用回归测试；Round 2 复核通过。 |
| Round 1 (`f76448c61`) | Blocking | `syncExternalAutostartFromDisk` 在读成功前更新 `lastConfigMtimeMs`，且未作废在途 `scheduledAtLoginInFlight` 导致旧值回填缓存 | 已在 `e4934051e` 修复：仅在 `NodeConfiguration.read` 成功后推进 `lastConfigMtimeMs`，引入单调 `scheduledAtLoginEpoch` 使在途探测不回写过期缓存；Round 2 复核通过。 |
| Round 1 (`f76448c61`) | Non-Blocking | `sameCanonicalPath` 仅用 `resolve()` 且未拒绝空 `rawState.config_path` | 已在 `e4934051e` 修复：改用 `realpath().catch(() => resolve())` 并要求 `rawState.config_path` 非空，补齐测试；Round 2 复核通过。 |
| Round 1 (`f76448c61`) | Non-Blocking | `connect_bridge_for_rpc` / `write_local_bridge` / `read_local_bridge_rpc_reply` 未共用单一总 deadline | 已在 `e4934051e` 修复：统一计算 `deadline = Instant::now() + timeout_dur` 并全链路使用 `timeout_at`；Round 2 复核通过。 |
| Round 1 (`f76448c61`) | Non-Blocking | 补齐 `scheduled_at_login` 剥离、非法 `PUT /config` 前置拦截、`context_epoch` 409 及 Unix socket 清理 | 已在 `e4934051e` 补齐全部测试与清理；Round 2 复核通过。 |
| Round 1 (`f76448c61`) | Non-Blocking | `createLocalNodeService` 启动预热探测未延后至 `start()` 后且未检查 `options.stopping()` | 已在 `e4934051e` 延后至 `localBridge.start()` 完成后并加 `options.stopping()` 守卫；Round 2 复核通过。 |

## 验证证据

- **Rust 全量单元测试**：`cargo test --lib`（`apps/desktop`）— **229 passed / 0 failed / 2 ignored**；修复后 `cargo test --lib local_bridge_fast_path` — **4 passed / 0 failed**（真实 Windows Named Pipe + Axum 宿主，无 Node CLI bundle）。
- **Node & IM 契约 Vitest**：6 个测试文件（`local-bridge-fast-path`、`node-runtime-settings`、`desktop-local-admin`、`worker-models-bridge`、`custom-acp-workers`、`desktop-local-inventory`）— **33 passed / 1 skipped / 0 failed**。
- **构建与静态门禁**：`pnpm build`、`pnpm typecheck`、`pnpm inventory:contracts`（0 错）、`python scripts/check_source_size.py`（阻断 0 份）、`python scripts/check_platform_parity.py --base-ref origin/develop` 通过。
- **Windows 真实守护进程实测（同机同进程对比）**：
  - 旧 CLI 路径（2 次 `node.exe` 启动）：`config` 1,384 ms + `inspect` 2,415 ms = **3,799 ms**
  - 新直连 Named Pipe 路径（0 次子进程启动）：首次 **203 ms**（`update` 183 ms + `inspect` 20 ms），稳态 **20–38 ms**（单次 `inspect` 降至 **14 ms**，保存+刷新整体提速 **100×–190×**）。

## 流程收口

- **独立代码审查**：Round 1 (`Changes Requested`) -> Round 2 (`Approved`)
- **开放问题**：无
