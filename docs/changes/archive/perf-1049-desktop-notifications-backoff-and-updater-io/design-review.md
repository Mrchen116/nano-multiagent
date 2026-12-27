# perf-1049: Desktop 后台通知退避、Toast XML 控制符过滤与更新器异步磁盘 I/O 优化 — 设计评审

## Round 1

- **Reviewer**: `audit-verifier` (`change-design-reviewer` + `performance-review` 设计模式)
- **Target**: `docs/changes/perf-1049-desktop-notifications-backoff-and-updater-io/{motivation.md,design.md}` @ `7c1edbcdf72d713d0ee6949a73b8df173057cf6b` (base `origin/develop` @ `04a90a67da432541866cde2e14cd3817442bce2d`)
- **review_mode**: `full`
- **mode_reason**: R1 首次独立设计评审，完整核对现状断言、关键决策、性能指标与不变量、五端对齐矩阵、审查安排及 delta-spec。
- **started_at**: `2026-12-21T01:56:20+08:00`
- **completed_at**: `2026-12-21T01:58:00+08:00`
- **duration**: `1m40s`

### Verdict

Approved (0 CRITICAL, 0 WARNING)

### Coverage 与证据

1. **现状断言与组装落点核实**：
   - 对照 `apps/desktop/src/notifications.rs:1034-1047, 1321-1540` 核实：`windows_notify::xml_escape` 确实未过滤 XML 1.0 非法控制码位；`StreamRetry::delay` 恒为 2s 无失败退避，且 `ticket_after` 冷却期间每轮 `retry.token.take()` 均重新请求 `GET /im/v1/auth/me`（且无 `Retry-After` 头的 `429` 未设置默认冷却窗口）。
   - 对照 `apps/desktop/src/updater.rs:636-723, 765, 1711` 与 `apps/desktop/src/updater/installer_download.rs:79-238` + `tests.rs:112-147` 核实：两处下载/校验路径均在 `async fn` 内直接执行同步 `file_sha256` 与 `fs::File::write_all`，`updater.rs:718, 765` 使用裸 `fs::rename` 绕过了 `crate::file_io::rename_with_retry`，且 `installer_download` 取消续传单测确实要求 `download().await` 返回 `cancelled` 时 `.part` 已刷盘并释放句柄。
2. **性能方案与不变量判断（`performance-review` 设计模式）**：
   - 退避曲线（`2s -> 4s -> 8s -> 16s -> 30s` ±15% 抖动）将离线 `POST /im/v1/auth/refresh` 压降至 ~2 次/分钟，外层 `tokio::select!` 在 `session_rx.changed()` 时直接重建 `StreamRetry::default()`，保持切服零等待不变量；`ticket_after` 期间复用 `(token, verified_user)` 并将轮询收敛至 `(at - now).min(10s)`，完整保留限流窗口内 HTTP `/im/v1/sync` 未读角标同步语义。
   - 单写盘 `spawn_blocking` 协程 + chunk ack 后再触发 `on_progress` + `tokio::select!` 外显式 `.await` `JoinHandle` 的时序闭合，既将 Tokio 工作线程大文件同步读写/哈希降至 0ms，又严格保持 Windows 句柄关闭与断点续传前缀字节一致性。
3. **架构边界、并行无冲突与门禁核验**：
   - 文件范围严格限定于 `apps/desktop/src/{notifications.rs,updater.rs,updater/installer_download.rs}`，不改 `Cargo.toml`，与其他并行 PR 零文件交集。
   - 独立运行 `docs_check.py --repo-root` 与 `check_platform_parity.py` 均通过；`## 五端对齐矩阵`（`Desktop (macOS)` / `Desktop (Windows)` `native-sync`，其余三端 `platform-exempt`）、`no spec delta`（对照 `docs/specs/im/desktop-client.md` 现行退避/通知/后台更新条款）、`不录` 录屏判断及 Stage 4 `通知` 双端 7 列《桌面原生验收表》安排均准确完备。

### Issues

无（0 CRITICAL, 0 WARNING）。

### Recommendations

- **`R1-R1`（可选实现细节提示，不阻断）**：`notifications.rs:1352-1391` 的 `sync_conversations_and_cursor` 当前返回 `Option<u64>`，在新搭服务 `max_event_id` 为空或回退 `GET /im/v1/conversations` 成功时也会返回 `None`。M1 实现“若 `/sync` 失败则清理 `verified_user` 并递增 `consecutive_failures`”时，建议让 `sync_conversations_and_cursor` 返回显式成功状态（如 `Result<Option<u64>, ()>` 或 `(Option<u64>, bool)`），避免把无历史事件的 `200 OK` 空库误判为离线失败。
