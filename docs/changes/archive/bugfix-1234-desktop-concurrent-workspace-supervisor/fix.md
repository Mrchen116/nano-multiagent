# bugfix-1234: Desktop 多团队本地节点监督并发隔离与前台优先调度

## 原始问题（R3-18）

`apps/desktop/src/lib.rs` 中的 `spawn_managed_node_supervisor` 仅使用单个后台线程串行遍历所有目标团队（`for (storage_key, _snapshot_fg) in targets`），并在串行循环内同步阻塞等待：

1. `state.node_lifecycle_lock(&storage_key).lock().unwrap()`：若用户在某一团队执行手动启停/重启/配置保存，整个监督线程会被锁阻塞。
2. `supervise_node(...)` -> `run_local_admin_sync(..., LocalAdminCommand::Supervise)`（45s 超时）与 `LocalAdminCommand::Lifecycle`（Windows 180s / macOS 120s 超时）：任意一个团队的 Gateway 启动卡顿或超时，都会把整个监督线程卡死 60–180s，且每 30s 周期重复触发。
3. 结果导致其他全部团队的自动恢复（包括前台活跃团队、后台保活团队）、Solo IM 后台保活检查，以及切换前台团队时的 `login_autostart_changed` 状态同步全部被连带阻塞。

## 修复

1. **职责拆分，抽离独立监督模块**：
   - 将原内联在 `apps/desktop/src/lib.rs` 的监督逻辑与测试完整抽离至 `apps/desktop/src/node_supervisor.rs`（非阻塞调度协调器，700 行）、`apps/desktop/src/node_supervisor/probe.rs`（单团队探活与生命周期监督，170 行）与 `apps/desktop/src/node_supervisor_tests.rs`（单元测试，382 行）；`apps/desktop/src/lib.rs` 从 1333 行收窄至 681 行（低于 800 行源码上限）。
2. **非阻塞调度循环 + 单 key single-flight 并发 worker + 前台优先预留**：
   - 主调度线程（`node-supervisor-scheduler`）绝不阻塞在 `node_lifecycle_lock` 或 `run_local_admin_sync` 上；每轮快速检查（1s tick，且通过 `mpsc::Receiver::recv_timeout` 在任意 worker 完成时立即唤醒，或按回滚重试 200ms 精确定时唤醒），及时完成前台切换的 `login_autostart_changed` 同步与 Solo IM 后台保活检查。
   - 维护共享协调状态（`in_flight: HashSet<String>`、按 `storage_key` 隔离的 `WorkspaceSupervisionSlot` 及 `initial_login_owners`），严格保证同一 `storage_key` 任意时刻最多 1 个 in-flight 监督 worker。
   - 设置有界 worker 并发上限（`MAX_CONCURRENT_SUPERVISE_WORKERS = 4`），并为当前前台活跃团队预留槽位（后台团队上限 `max_workers - 1 = 3`），同时前台团队永远排在目标队列首位；即使多个后台团队全部卡死，前台团队及新切入的前台团队仍会立即调度、不被饿死。
3. **非阻塞手动锁退让、语义完整保留与 panic 兜底**：
   - 每个 per-workspace worker 使用 `node_lifecycle_lock.try_lock()`：若用户正在对该团队执行手动启停/重启/配置操作（`WouldBlock`），worker 立即退出并释放并发槽位，调度器安排 3s 短重试，绝不阻塞其他团队或排队执行过期监督。
   - 在持锁后继续复核 `should_supervise_workspace_now(...)`，完整保留活跃归属校验、`user_stopped: true` 主动停止抑制、以及首次检查失败时的启动热更新回滚（`clear_startup_promotion_backup` / `rollback_startup_promotion_if_needed`）和错误指数退避/去重通知语义。
   - worker 内置 RAII `CompletionGuard`，即便发生 panic 也会在 unwind 时通过 `Drop` 上报 `WorkerOutcome::Panicked` 清理 `in_flight` 并安排退避重试，避免单团队永久卡死。
   - 通过 `SuperviseRunner` 注入接缝解耦 `supervise_node` 与调度器，便于单元测试精准模拟单团队阻塞、锁竞争与 panic 恢复。

## 验证

- `cargo test --manifest-path apps/desktop/Cargo.toml --lib node_supervisor`：6/6 passed（覆盖：团队 A 卡死时团队 B <1s 恢复；后台团队卡死占满后台并发上限时前台切换立即执行；单 key single-flight 与手动持有 `node_lifecycle_lock` 时 `try_lock` 退让且不阻塞其他团队；`user_stopped: true` 抑制监督与 worker panic 通过 `Drop` 释放槽位并重试；`gateway_config_mismatch` 退避去重与上下文隔离恢复）。
- `cargo test --manifest-path apps/desktop/Cargo.toml --lib -- node_supervisor::tests:: stop_retries_delayed_host_until_accepted_then_waits_for_lock reaps_dead_gateway_lifecycle_lock_while_respecting_live_owner foreground_window_creation_failure_aborts_startup_and_cleans_host_state`：9/9 passed。
- `cargo check --manifest-path apps/desktop/Cargo.toml --tests`：编译通过，新增及修改文件零告警。
- `python scripts/check_source_size.py --base origin/develop --head HEAD`：阻断 0 份（`lib.rs` 681 行、`node_supervisor.rs` 700 行、`node_supervisor/probe.rs` 170 行、`node_supervisor_tests.rs` 382 行）。
- `python scripts/check_change_unit_archived.py --base-ref origin/develop --head-ref unit/bugfix-1234-desktop-concurrent-workspace-supervisor`：通过。
- `python scripts/check_platform_parity.py --base-ref origin/develop --head-ref unit/bugfix-1234-desktop-concurrent-workspace-supervisor`：通过。
