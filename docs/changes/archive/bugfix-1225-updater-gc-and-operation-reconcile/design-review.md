# bugfix-1225-updater-gc-and-operation-reconcile — Design Review

## Round 1

### Verdict
Approved

### 评审意见与核对要点

1. **跨进程锁序与并发安全性（R2-P03）**：
   - Rust 侧锁层级固定为 `versions.lock -> (runtimes/<rt>.publish-lock | versions/<ver>.publish-lock)`，Node 侧不获取 `versions.lock`，且 `cache/.prepare-<uuid>.publish-lock` 路径进程唯一无竞争，彻底杜绝死锁与 `proper-lockfile` 同进程键冲突。
   - Windows 侧 `reclaim_expired_publication_lock` 在 deny-delete 句柄上二次校验过期后再置 `DeleteFile: true`，Unix 侧二次校验过期后执行非递归 `remove_dir`，避免误删活跃锁或用户目录。
   - 对 `versions/<sha>` 刚崩溃未就绪槽位（`<= 10s`）保留宽限保护，与 `seed_tests` 的恢复契约兼容；对超宽限期孤立 stage、悬空 `.junction` 与废弃锁在启动期彻底回收。
2. **多端操作切换对账与零契约兼容（R2-P04 / 决策 D2 方案 A）**：
   - `online.rs` 仅扩展消费 `GET /im/v1/nodes` 现有响应中的 `update.current` 与 `update.operation.target`（全可选默认），无需修改 IM 服务端或 `@nano/product-contracts`。
   - 区分同目标活跃接管、异目标/终态退出对账与连续 2 次缺失确认，同时收口 `on_internal_reload_assets` 与 `cancel_desktop_update`（200 终态 / 404 / 409 二次探测），消除所有阻塞死锁路径。
3. **五端对齐矩阵**：
   - `Desktop (macOS)`、`Desktop (Windows)` 与 `Node (macOS / Windows / Linux)` 均标记 `native-sync` 并在本次 Diff 同步交付；`Web` 与 `iOS` 合理豁免。
