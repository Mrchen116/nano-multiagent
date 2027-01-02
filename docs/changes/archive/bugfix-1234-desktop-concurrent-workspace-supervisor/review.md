# bugfix-1234 Independent Code Review

## 范围与版本

- Reviewed HEAD: `afca691f14027b869c784ef4f1f0061dee729f52`
- Validated At: `afca691f14027b869c784ef4f1f0061dee729f52`
- Base Ref: `origin/develop`
- Spec Delta: No Spec Delta（Bugfix lite，仅重构 Desktop 本地节点监督调度模型，无跨包公共契约或前端/iOS 规格变更）
- 整体结论: Approved

## 审查结果

| 维度 | 检查范围与核验结论 | 判断 |
|---|---|---|
| 根因消除与非阻塞调度 | `apps/desktop/src/node_supervisor.rs` 将原单线程串行监督拆为非阻塞调度线程 + per-workspace 并发 worker；主调度线程绝不调用 `run_local_admin_sync` 或阻塞等待 `node_lifecycle_lock`，通过 `mpsc::Receiver::recv_timeout` 在完成时立即唤醒，前台切换 `login_autostart_changed` 与 Solo IM 保活不再受单团队卡顿影响。 | pass |
| 并发有界、前台优先与单 key single-flight | `in_flight: HashSet<String>` 严格保证同一 `storage_key` 至多 1 个活跃 worker；`MAX_CONCURRENT_SUPERVISE_WORKERS = 4` 下后台并发上限为 `max_workers - 1 = 3`，始终为前台活跃团队保留槽位，避免后台卡顿团队饿死前台团队或团队切换。 | pass |
| 锁竞争退让、语义保留与 panic 安全 | worker 采用 `node_lifecycle_lock.try_lock()`，遇手动操作 `WouldBlock` 立即释放槽位并按 3s 退避重试；持锁后继续执行 `should_supervise_workspace_now`、启动热更新备份清理/回滚、`user_stopped: true` 主动停止抑制、owner 变更隔离与错误指数退避去重；`CompletionGuard` 在 `Drop` 中兜底发送 `WorkerOutcome::Panicked`，避免 `in_flight` 泄漏。 | pass |
| 模块拆分、文件规模与测试覆盖 | `apps/desktop/src/lib.rs` 从 1333 行收窄至 681 行；`node_supervisor.rs`（700 行）、`node_supervisor/probe.rs`（170 行）与 `node_supervisor_tests.rs`（382 行）均满足源码与测试规模约束；新增 4 组并发/优先级/锁竞争/主动停止与 panic 恢复测试并保留原有 2 组错误退避与上下文测试，全部通过且零编译告警。 | pass |

## Findings

1. **未使用的非测试导入已清理**：初版抽离后 `cargo check --tests` 提示 `apps/desktop/src/lib.rs` 顶层 `write_private_json` 仅在 `#[cfg(test)]` 使用，已下沉至 `#[cfg(test)] mod tests`，复检 `cargo check --tests` 新增与修改文件零告警。
2. **与 `local_node` 测试环境的说明**：独立 worktree 未执行 `pnpm install`，因此 `local_node` 全量测试中仅 1 项依赖 `apps/node/node_modules/proper-lockfile` 的既有打包测试失败，其余 24/25 项及全部 `node_supervisor`（6/6）与 `lib::tests`（3/3）均通过。

## 流程收口

- 变更单元类型: Bugfix lite（`docs/changes/archive/bugfix-1234-desktop-concurrent-workspace-supervisor/fix.md` + `review.md`）
- 总评: Approved
- 开放问题: 无
