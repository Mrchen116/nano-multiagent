# bugfix-1225-updater-gc-and-operation-reconcile — Design

## 设计总览

本设计在零 IM 契约变更、保持 Windows/macOS/Linux 语义一致的前提下，分两条链路根治 **R2-P03** 与 **R2-P04**。

### 一、R2-P03：统一发布租约保护与安全孤立回收

1. **共享租约原语（`apps/desktop/src/local_node/publication.rs`）**
   - 导出租约超时常量 `PUBLICATION_LEASE_STALE_SECS = 10`（与 Node `proper-lockfile` 默认 5s 续约 / 10s 过期保持一致）。
   - 新增 `reclaim_expired_publication_lock(lock_path: &Path) -> bool`：
     - **Windows**：以 `DELETE | FILE_READ_ATTRIBUTES`、拒绝删除共享（`share_mode(3)`）和 `FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT` 直接打开已有锁目录，在句柄上重新校验 `expired_directory(&meta)`，仅在确认过期且为空目录时设置 `FILE_DISPOSITION_INFO { DeleteFile: true }` 原子删除；绝不与活跃 Rust `PublicationLock` 或续约中的 `proper-lockfile` 竞争。
     - **Unix**：二次确认 `publication_expired(lock_path) == Ok(true)` 后使用非递归 `fs::remove_dir(lock_path)` 仅移除空锁目录。

2. **Runtime 槽位跨进程互斥（`apps/desktop/src/local_node/archive.rs`）**
   - `RuntimeArchive::install` 在检查 `is_runtime_slot_healthy(target)` 为否后获取 `PublicationLock::acquire(target)`（路径 `runtimes/<rt_sha>.publish-lock`，与 `update-worker.ts` 共享同一锁路径），随后执行二次健康检查，防止 Rust 安装器/热更新解包与独立 Node `update-worker` 竞争同一槽位。
   - 锁顺序保持严格无环：Rust 侧始终先持 `versions.lock` 再按序分别获取/释放 `runtimes/<rt_sha>.publish-lock` 与 `versions/<ver_sha>.publish-lock`；Node 侧不持 `versions.lock`，不存在死锁可能。
   - 对 `InstallerSeed` 的 OS 权限类错误（非 `ErrorKind::Other`）保持 `Create runtime directory in <dir>: <err>` 前缀，兼容既有安装包权限引导与单测契约。

3. **准备期全流程租约（`apps/node/src/update-worker.ts`）**
   - `prepareSplitArchiveUpdate` 在确认目标槽位尚未就绪后、开始下载 descriptor/runtime/app 前，创建进程唯一的空目录租约 `cache/.prepare-<uuid>.publish-lock`，以 5s `unref()` 定时器刷新 mtime，并在 `finally` 中停止定时器并清理目录。
   - 该租约不与其他并发 `prepareSplitArchiveUpdate` 竞争路径，避免 `proper-lockfile` 同进程复用 `file` 键冲突，同时与 Desktop GC 的 `*.publish-lock` 检查机制完全对齐，覆盖“下载完 runtime 后、获取 version 锁前”的保护盲区。

4. **统一租约扫描与分级 GC（`apps/desktop/src/updater/gc.rs`）**
   - 新增 `scan_publish_locks(dir)`，在 `prune_stale_update_cache_inner` 入口依次扫描 `versions/`、`runtimes/` 与 `cache/` 中所有 `*.publish-lock`：只要任一目录存在未确认过期的锁（`!matches!(publication_expired, Ok(true))`），立即放弃本轮 GC（`return;`），统一保护三个目录。
   - **运行期 GC（`!clean_stale_temps`）**：
     - 不回收任何 `*.publish-lock`，并将带过期锁的版本/runtime `sha` 暂留 `keep_shas`，确保 Windows/Unix 行为一致。
     - `versions/` 跳过 `.version-stage-*`、`.app-extract-*`、`.seed-*`、`.ota-*`、`*.publish-lock`。
     - `runtimes/` 跳过 `.runtime-stage-*`（含 `.junction`）、`seed-content-*`、`ota-rt-*`、`*.publish-lock`。
     - `cache/` 跳过 `*.publish-lock` 及 `.part-*` / `.seed-part` / `.part`。
   - **启动期 GC（`clean_stale_temps == true`）**：
     - 对于 `versions/<sha>.publish-lock`：若 `versions/<sha>` 存在、未就绪且 mtime 未超宽限期（`<= 10s`），保留该槽位与锁（完整兼容 `seed_tests` 中刚崩溃发布者的保护与恢复契约）；若槽位不存在、已 `.ready` 或已超宽限期（`> 10s`），通过 `reclaim_expired_publication_lock` 安全回收锁且不再将废弃 `sha` 钉入 `keep_shas`。
     - 回收 `runtimes/*.publish-lock` 与 `cache/*.publish-lock`。
     - 对 mtime 超过 `STALE_TEMP_GRACE`（10s）的孤立 `.version-stage-*`、`.app-extract-*`、`.runtime-stage-*`（含 `.junction`，通过 `symlink_metadata` 兼容悬空 junction）执行清理。
     - 清理未引用的旧 `runtimes/<64-hex>` 前同样获取 `PublicationLock::acquire`，与 `versions/` 保持一致。

### 二、R2-P04：多端更新操作切换对账与收口（决策 D2 方案 A）

1. **轮询投影扩展（`apps/desktop/src/updater/online.rs`）**
   - 扩展 `NodeUpdateRow` / `NodeUpdateActivity` 解析 `update.current { sha256, version }` 与 `update.operation { id, state, cancel_requested, target { sha256, version } }`，新增字段均带 `#[serde(default)]`，完全兼容老版 IM 与既有单测桩。
   - 轮询器维护可变 `tracked_op_id` 与连续缺失计数 `missing_polls`（阈值 `MISSING_OP_CONFIRM_POLLS = 2`）：
     - **`operation == None` 或节点缺失**：连续 2 次确认后退出轮询，调用 `reconcile_abandoned_operation` 对账，防止单次读抖动误退且绝不死循环。
     - **`op.id != tracked_op_id` 且新 `op` 活跃、目标 `sha256` 相同**：原子更新 `rt.node_operation_id = Some(op.id.clone())` 与 `tracked_op_id`，在同一轮迭代直接按新 `op.state` 推进，保证后续取消请求作用于新 `op.id`。
     - **`op.id != tracked_op_id` 且目标不同或新 `op` 已终态**：调用 `reconcile_abandoned_operation` 并退出旧轮询器。
   - **`reconcile_abandoned_operation` 对账规则**：
     - 任一证据（本地 UI 指针、本地节点 active bundle、远端 `update.current.sha256`、或同目标新 `op` 已 `succeeded`）表明已达目标 `sha256`：收敛为 `up_to_date`、按需触发 `on_internal_reload_assets` 与缓存清理。
     - 否则：清除 `rt.node_operation_id`，将阻塞态 `waiting_for_tasks` / `switching` 重置为 `idle`（清空过期 `mode`/`target`/`error_code`），通知 UI，并在同一上下文 epoch 下异步触发一次 `check_for_updates(state, false)` 刷新最新状态。

2. **资源重载与取消收口（`activation.rs` / `apply.rs`）**
   - `activation.rs::on_internal_reload_assets`：成功将本地 `.desktop-active.json` 切换到 `sha` 后，若 `rt.target.sha256 == sha`，同步清除 `rt.node_operation_id` 并将 `rt.phase` 收敛为 `up_to_date`（保留 `previous_ui` 以维持 WebView 启动校验期间的 `switching` 快照语义，直至 `finish_ui_boot` 确认）。
   - `apply.rs::cancel_desktop_update`：使用 `request_node_cancellation_detailed` 区分三类响应：
     - `200 OK` 且返回终态：立即调用 `apply_terminal_operation_state` 收敛，不滞留阻塞态；
     - `404 Not Found`：操作或节点周期已不存在，立即调用 `reconcile_abandoned_operation` 解除阻塞；
     - `409 Conflict`：调用 `reconcile_node_operation_after_conflict` 查询一次 `GET /im/v1/nodes`——若确认 `op_id` 仍在 `switching`/`verifying`/`rolling_back`，更新 `phase = "switching"` 并返回错误；若已终态或已被取代/消失，立即收敛并返回最新快照。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| `Web` | `platform-exempt` | 仅涉及桌面宿主更新器磁盘 GC 与在线节点更新轮询对账，无 Web 前端代码或共享 HTTP/前端契约变更 | 无 |
| `Desktop (macOS)` | `native-sync` | 同步修复 `apps/desktop/src/updater/{gc,online,activation,apply}.rs` 与 `apps/desktop/src/local_node/{archive,publication}.rs` 的发布租约保护、孤立临时目录回收与多端操作切换对账 | `cargo test --lib updater`、`cargo test --lib local_node` |
| `Desktop (Windows)` | `native-sync` | 同步修复 `apps/desktop` 同一套 Rust 更新器与 Windows 句柄级 `reclaim_expired_publication_lock`、`.runtime-stage-*.junction` 回收及操作对账逻辑 | `cargo test --lib updater`、`cargo test --lib local_node` |
| `iOS` | `platform-exempt` | iOS 客户端不托管桌面更新器 GC 或本地 Node 热更新轮询流程，且无共享协议变更 | 无 |
| `Node (macOS / Windows / Linux)` | `native-sync` | `apps/node/src/update-worker.ts` 在 `prepareSplitArchiveUpdate` 全过程持有唯一 `cache/.prepare-<uuid>.publish-lock` 租约，与桌面端 GC 统一对齐 | `pnpm --filter @nano/node build`、`vitest run apps/node/tests/desktop-update-publication.test.ts apps/node/tests/update-worker-pipeline.test.ts` |

## 本次审查安排

| 审查维度 | 能力 | 范围与重点 |
|---|---|---|
| 核心代码与并发安全 | `code-review` | 核对发布锁顺序无死锁、Windows/Unix 回收语义一致、零 IM 契约破坏及单测覆盖完整性 |
| 治理与合约门禁 | `ci-contracts` | `check_source_size.py`、`check_change_unit_archived.py`、`check_platform_parity.py`、`test_test_naming_and_size_contract.py` |
