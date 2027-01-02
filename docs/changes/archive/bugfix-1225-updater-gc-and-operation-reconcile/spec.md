# bugfix-1225-updater-gc-and-operation-reconcile — Spec

## 背景与问题陈述

本变更单元修复桌面端更新器与本地节点热更新协作中的两类可靠性缺陷（审计编号 **R2-P03** 与 **R2-P04**）：

### 问题 1（R2-P03）：热更新中断遗留临时目录无法回收，且并发 GC 误删活跃 runtime stage 与缓存

1. **孤立临时目录永久残留**：`apps/node/src/update-worker.ts` 在 `versions/<sha>.publish-lock` 保护下创建 `versions/.version-stage-*` 与 `versions/.app-extract-*`，仅在 JS `finally` 中清理；进程被强杀或断电后永久遗留。桌面端 `apps/desktop/src/updater/gc.rs` 无条件跳过 `*.publish-lock`、`.version-stage-*` 与 `.app-extract-*`，即使启动期 GC（`clean_stale_temps == true`）且发布者已死亡，也永不回收；且过期 `versions/<sha>.publish-lock` 还会把废弃未就绪版本永久钉死在 `keep_shas`。
2. **并发 GC 误删活跃 runtime stage / 缓存**：`update-worker.ts` 在 runtime 解包阶段持有 `runtimes/<rt_sha>.publish-lock` 并创建 `runtimes/.runtime-stage-*`（Windows 含 `.runtime-stage-*.junction`），同时在 `cache/` 存放待解包归档。但 `gc.rs` 完全未检查 `runtimes/*.publish-lock`（也无下载/准备期统一租约），且在运行期 GC（`clean_stale_temps == false`）未豁免 `.runtime-stage-*` 与 `*.publish-lock`，会直接删除正在解包的 runtime stage 与刚下载的缓存文件。
3. **Rust 与 Node 缺少 runtime 槽位发布锁互斥**：`apps/desktop/src/local_node/archive.rs` 的 `RuntimeArchive::install` 仅依赖 `versions.lock` 而未获取 `runtimes/<rt_sha>.publish-lock`，可能与独立进程 `update-worker.ts` 并发竞争同一 runtime 槽位。

### 问题 2（R2-P04）：多端更新操作切换时桌面端无限等待旧 operation（决策 D2 方案 A）

1. **无限死等旧 operation**：`apps/im-server/src/node-updates.ts` 的 `GET /im/v1/nodes` 仅返回节点最新一条 `update.operation`（同一节点同一时刻至多 1 个活跃 operation）。当另一端取消原操作 `op1` 并发起新操作 `op2`，或节点重绑导致 `operation == None` 时，`apps/desktop/src/updater/online.rs` 对 `op.id != op_id` 与 `operation == None` 无条件 `continue`，陷入 10s 周期无限死循环。
2. **手动/自动检查更新门禁被永久锁死**：`apps/desktop/src/updater.rs::check_for_updates` 在 `phase` 处于 `waiting_for_tasks` / `switching` 时直接返回快照；poller 无限循环导致更新状态永久阻塞。
3. **连带收口缺口**：`activation.rs::on_internal_reload_assets` 切换到目标版本后未清理旧 `node_operation_id` 与 `phase`；`apply.rs::cancel_desktop_update` 遇到终态返回或 `404`/`409` 时未与真实节点状态对账，可能将状态留在阻塞态。

## 产品决策（D2 方案 A）

采用零 IM 协议变更的客户端对账方案（兼容所有既有 IM 服务端版本）：
- 桌面端轮询器直接解析 `GET /im/v1/nodes` 已返回的 `update.current` 与 `update.operation.target` 字段。
- 发现 `op.id != tracked_op_id` 时：若新 `op` 仍处于活跃态且目标 `sha256` 相同，平滑接管跟踪新 `op.id`；若目标不同或新 `op` 已终态，立即退出旧 poller、清理 `node_operation_id` 与阻塞 `phase`，按本地/远端当前版本对账（已达目标则收敛为 `up_to_date` 并触发重载，否则解除阻塞并触发后台刷新）。
- 发现 `operation == None` 或节点消失时：经连续 2 次轮询确认后同样退出并完成对账。

## 验收标准

1. 活跃的 `versions/*.publish-lock`、`runtimes/*.publish-lock` 或 `cache/*.publish-lock` 均会阻止运行期 GC 与启动期 GC 删除任何版本、runtime、临时目录或缓存文件。
2. 运行期 GC（`clean_stale_temps == false`）豁免 `.runtime-stage-*`（含 `.junction`）、`.version-stage-*`、`.app-extract-*`、`*.publish-lock` 及带过期锁的槽位；启动期 GC（`clean_stale_temps == true`）在确认无任何活锁后，安全回收超过租约宽限期（10s）的孤立临时目录、过期发布锁及废弃未就绪版本，同时保留宽限期内未就绪版本的恢复契约（兼容 `seed_tests`）。
3. `RuntimeArchive::install` 获取 `runtimes/<rt_sha>.publish-lock` 互斥锁，拒绝与活跃发布者并发写入同一 runtime 槽位，且不破坏既有 Windows 权限错误提示契约。
4. 在线更新 poller 遇到不同目标 `op2` 时立即退出、清理 `node_operation_id` 并解锁 `check_for_updates`；遇到同目标活跃 `op2` 时平滑接管并在 `op2` 终态时收敛；连续 2 次观测 `operation == None` 时退出并按版本对账。
5. `on_internal_reload_assets` 达到目标 `sha256` 时清理 `node_operation_id` 并收敛 `phase`；`cancel_desktop_update` 正确处理 `200` 终态、`404` 及 `409`（通过一次 `/im/v1/nodes` 探测区分真正在切换与已结束/被取代）。
