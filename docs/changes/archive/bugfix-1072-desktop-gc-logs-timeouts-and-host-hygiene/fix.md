# bugfix-1072: Desktop 磁盘 GC、安装器缓存清理、日志轮转、超时防护与 Windows 宿主卫生修复

## Relations

- Related: feat-790-desktop-client, feat-921-desktop-local-solo-workspace, bugfix-1060-windows-launcher-uri-and-window, bugfix-1062-desktop-splash-deep-link

## 现象 / 复现

本单元汇总内网与 Windows 桌面端运行稳定性巡检发现的 9 项宿主卫生与容错问题（A1、Q2、B5、B6、B7、B8、B9、B10、B15）：

1. **A1（磁盘持续膨胀）**：`versions/<sha>`、`runtimes/<sha>`、Windows junction 对应的 `seed-content-*` / `ota-rt-*` 底层目录以及 `cache/`、`cache/installers/` 下的子目录从未被垃圾回收，长期运行与多次更新后持续占用 C:/D: 盘空间。
2. **Q2（全新/覆盖安装残留待推广更新缓存）**：运行官方安装器执行 `--prepare-seed` 后，`update-offers/` 缓存的 `advertised_manifest`、`.desktop-switch.json` 以及 `desktop-ui-active.json` 中残留的旧状态未被彻底清理，新装应用首次启动可能立即尝试切换回旧缓存更新。
3. **B5（静态资源服务同步阻塞 Tokio 异步线程）**：`host_server.rs` 的 `handle_static_or_spa` 在异步运行时线程上同步解析活跃 UI bundle 并执行 `fs::read` / `fs::read_to_string` / `is_file()`。
4. **B6（日志尾读取整文件、日志无限增长、失败页持续 600ms 轮询）**：`host_server.rs` 与 `local_im.rs` 的 `read_log_tail` 读取整个日志文件；`desktop-host.log`、`solo-im/im-server.log`、`gateway.log`、`node-update.log` 缺少大小上限轮转；宿主启动准备/失败页进入终态 `failed` 后仍以 600ms 频率持续轮询 `/desktop/v1/context`。
5. **B7（更新轮询器每秒拉起 `node.exe` 并重复推送 UI 事件）**：`spawn_solo_task_drain_poller` 与 `spawn_online_node_update_poller` 固定 1 秒轮询且在状态未变化时反复触发 `notify_ui_updater_changed`。
6. **B8（`quit::run` 持锁读取子进程 stdout 无超时）**：`quit::run` 在调用方持有 `node_lifecycle_lock` 期间无限阻塞于 `stdout.read_to_end`，子进程卡死会永久锁死节点管理与托盘操作。
7. **B9（更新清单检查超时过长、缺少连接超时且 `checking` 卡住后忽略手动重试）**：清单检查沿用 150 秒客户端超时；`lan.rs` 与 `network_proxy/mod.rs` 默认缺少 `connect_timeout`；且 `phase == "checking"` 时点击手动检查会被静默忽略。
8. **B10（Windows Toast `clear_stale` 遇首个 COM/XML 错误即中止）**：遍历历史 Toast 时任一条目的 `GetAt` / `Content` / `DocumentElement` / `GetAttribute("launch")` 报错会通过 `?` 直接返回，导致后续旧通知未被 `ClearWithId` 清理。
9. **B15（临时文件泄漏、监管 WARN 刷屏与 Windows Launcher 启动阻塞）**：异常退出遗留 `.exit-*` 与 `*.tmp-*` 文件且 `fs::write` 失败未删 `.tmp-*`；`lib.rs` 遇到确定性 `Gateway state belongs to another config` 每 30 秒重复写 WARN；`packaging/windows/Launcher.cs` 在 `Application.Run` 前同步串行拉起 `node.exe` 查询连接名称阻塞管理窗口弹出。

## 根因与不变量

- `RuntimeArchive::install` 在 Windows 上通过目录联接（junction）保留 `seed-content-*` / `ota-rt-*` 底层目录，`prune_stale_update_cache` 既不遍历 `versions/` 与 `runtimes/`，也在 `cache/` 中因 `if !path.is_file() { continue; }` 跳过所有子目录，且未纳入 `desktop-ui-active.json` 的 `previous_ui` 回滚指针。
- `prepare_installer_seed` 在同版本重装/修复时因 `seed_changed == false` 跳过指针与待推广状态清理，且未清理 `update-offers/` 和 `.desktop-switch.json`。
- `handle_static_or_spa` 每次请求都在异步线程同步读盘，同时必须严格保留 `Cache-Control: no-store` 防止 WebView2 跨回环端口复用产生启发式缓存。
- 日志读取未用 `SeekFrom::End` 定位尾部 4 KiB，且写入点未做 10 MiB 单备份 `.prev` 轮转。
- 轮询器与子进程等待缺少退避、状态去重与硬超时边界。

必须保住的不变量：
- 磁盘 GC 必须保留活跃版本、回滚版本（`previous_ui` / `previous_sha256`）、种子版本、已就绪待推广版本及当前 `runtimes/<sha>` symlink/junction 所指向的底层目录，删除失败（Windows 文件占用）时优雅跳过待下次启动重试，且绝不穿透删除 junction 目标。
- `handle_static_or_spa` 所有静态资源与 HTML 响应必须继续返回 `Cache-Control: no-store`（既有契约测试不得放松）。
- 不向回滚 UI 文案添加短 commit/build hash，保持版本文案干净。
- C# 宿主代码保持 `.NET Framework` 收件箱 `csc.exe`（C# 5）语法兼容。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| M1-fix | A1/Q2/B5/B6/B7/B8/B9/B10/B15 的 Rust 与 Windows C# 修复是否覆盖全部根因与并发/锁/边界条件，是否保持 `Cache-Control: no-store`、Windows junction 安全删除与 C# 5 兼容性 | change-code-review | `cargo test --manifest-path apps/desktop/Cargo.toml --lib`（含 10 项新增专项回归测试）+ `desktop-windows-host.test.mjs` + `test_desktop_packaging.py` + 5 项仓库门禁脚本 |

**关键旅程录屏**: 不录：本次修复聚焦宿主后台磁盘 GC、日志轮转、超时边界、异步静态读取、Windows Toast 容错及 Windows 宿主卫生，均由 Rust 单元/回环集成测试与包装契约测试覆盖，桌面原生通知交互实测留待真机验收并按规范记入 `review.md` 缺口表。

## 修复

- **A1 磁盘 GC（`apps/desktop/src/file_io.rs`、`apps/desktop/src/updater.rs`、`apps/desktop/src/lib.rs`）**：
  - 在 `file_io.rs` 新增 `remove_file_with_retry` 与 `remove_dir_all_with_retry`，对 symlink / Windows 目录联接仅删链接本身不穿透目标，并在 Windows 共享/访问冲突（5/32/33/145）时短暂退避重试，仍被占用则优雅跳过。
  - 在 `updater.rs` 扩展 `prune_stale_update_cache` 并新增 `prune_stale_desktop_artifacts_on_startup` / `spawn_startup_artifact_gc`：汇总 `seed-current.json`、`desktop-ui-active.json`（含 `origins` 与 `previous_ui` 回滚指针）、`update-offers/`（已就绪版本与安装器）、各连接 `.desktop-active.json` / `.desktop-switch.json` / `.windows-active.json` / `.windows-switch.json` 以及 `descriptor-*.json` / `.release-manifest.json` 的引用集合，并在 Windows 上做大小写无关路径匹配以追踪 `versions/<kept>/runtime` 与 `runtimes/<kept>` 的 symlink/junction 及规范化底层目录；运行时 GC 保留在途 `seed-content-*`/`ota-rt-*`/`.ota-*`/`.seed-*`，启动 GC 串行持有 `updater.task_lock` 后安全清理全部未引用孤儿目录与 `cache/` 陈旧文件/子目录。
- **Q2 全新安装器待推广缓存清理（`apps/desktop/src/local_node.rs`）**：
  - 新增 `clear_stale_pending_update_state`，清理 `update-offers/` 缓存的 `advertised_manifest` 与各连接 `.desktop-switch.json`；在 `advance_managed_active_pointers_to_seed` 同步清空 `deferred_auto` 并调用上述清理；在 `prepare_installer_seed`（`--prepare-seed`）无论种子 SHA 是否与磁盘既有值一致，均强制对齐活跃指针并清空陈旧待推广缓存。
- **B5 静态资源异步化与活跃 UI Bundle 缓存（`apps/desktop/src/host_server.rs`）**：
  - 在 `HostSharedState` 新增 `ui_bundle_cache`，以指针文件（`desktop-ui-active.json` / `.desktop-active.json` / `seed-current.json`）元数据签名（mtime、长度、Unix inode）与 `reload_generation` 做缓存失效校验。
  - 将 `handle_static_or_spa` 内的全部文件系统读取、bundle 解析、`remember_served_ui` 与准备页日志读取移入 `tokio::task::spawn_blocking`，并在缓存目录缺失时自动失效重解析一次；严格保留全部响应的 `Cache-Control: no-store`。
- **B6 尾部读取、日志轮转与失败页停轮询（`apps/desktop/src/config.rs`、`apps/desktop/src/host_server.rs`、`apps/desktop/src/local_im.rs`、`packaging/windows-host/GatewayHost.cs`、`packaging/desktop/windows/DesktopGatewayHost.cs`）**：
  - 在 `config.rs` 新增 `read_file_tail_utf8`（`SeekFrom::End` 读取尾部并在落入多字节 UTF-8 续字节时跳过前导续字节），供 `host_server.rs` 与 `local_im.rs` 复用。
  - 在 `config.rs` 新增 10 MiB 阈值单 `.prev` 备份轮转 `rotate_log_if_needed`，接入 `append_host_log`（加互斥锁防同进程并发竞争）与 `local_im.rs` Solo IM 启动路径；在 `GatewayHost.cs` 与 `DesktopGatewayHost.cs` 新增 10 MiB `RotateLogIfNeeded` 并在 `gateway.log`、`node-update.log` 写入前调用。
  - 在 `host_server.rs` 启动准备/失败页脚本新增 `isTerminalFailureState` / `stopPolling` / `syncPolling`，进入终态 `failed` 后停止 600ms `setInterval`，点击重试、`focus` 或宿主上下文事件仍可即时刷新。
- **B7 更新轮询退避与事件去重（`apps/desktop/src/updater.rs`）**：
  - `spawn_solo_task_drain_poller` 与 `spawn_online_node_update_poller` 改为 3 秒起步、无变化时逐步退避至 10 秒（状态变化重置为 3 秒），且仅在 `phase` 或 `active_tasks` 真正变化时调用 `notify_ui_updater_changed`。
- **B8 `quit::run` 运行时硬超时（`apps/desktop/src/quit.rs`、`apps/desktop/src/local_node.rs`）**：
  - 引入 `run_with_timeout` 与按命令分类的超时策略（`Connect` / `Lifecycle` / `Config` 为 Windows 180 秒 / 非 Windows 120 秒以覆盖冷启动与回滚预算，其余快速只读命令 45 秒，退出阶段按退出宽限期封顶 8 秒），双线程排空 stdout/stderr 并循环 `try_wait`，超时后强制 `kill` + `wait` 并返回 `io::ErrorKind::TimedOut`，子进程退出后对管道排空加 2 秒上限以防孙进程继承管道句柄导致永久挂起。
- **B9 清单超时、连接超时与手动重试接管（`apps/desktop/src/updater.rs`、`apps/desktop/src/lan.rs`、`apps/desktop/src/network_proxy/mod.rs`）**：
  - 清单请求设置 15 秒单次请求超时；为 `lan.rs` `direct_client` 与 `network_proxy/mod.rs` `build_reqwest_client` 默认配置 5 秒 `connect_timeout`（保留 150 秒总超时用于长 RPC）。
  - 为 `OriginUpdaterRuntime` 增加 `check_generation` 与 `checking_started_at`，允许手动检查（或超期 `checking`）递世代次接管卡死检查，并在内存状态提交以及 `update-offers/` 磁盘读写前统一校验代次，阻止旧请求晚到结果覆盖新状态或误删有效 offer。
- **B10 Windows Toast `clear_stale` 容错（`apps/desktop/src/notifications.rs`）**：
  - 抽取跨平台 `has_stale_toast_entry` 遍历逻辑，在 `windows_notify::clear_stale` 中对单条 Toast 的 `GetAt` / XML / `GetAttribute("launch")` COM 错误记录 WARN 日志并 `continue`，确保不提前中止并继续检测与调用 `ClearWithId`。
- **B15 启动残留清理、监管退避去重与 Windows Launcher 异步加载（`apps/desktop/src/quit.rs`、`apps/desktop/src/config.rs`、`apps/desktop/src/local_im.rs`、`apps/desktop/src/lib.rs`、`packaging/windows/Launcher.cs`）**：
  - `write_private_json` 与 `write_private_bytes` 在 `fs::write` 失败时立即清理临时 `.tmp-*` 文件；启动时在 `lib.rs` 清理陈旧 `.exit-*` 与 `*.tmp-*` 文件（排除当前进程自身文件）。
  - `lib.rs` 监管循环对确定性 `Gateway state belongs to another config` 实施指数退避（30s -> 60s -> 120s -> 240s -> 300s）并去重相同 WARN 日志。
  - `packaging/windows/Launcher.cs` `Manage()` 移除 `Application.Run` 前同步串行 `node.exe` 调用，先用目录名即时展示管理窗口，再于 `window.Shown` 通过 `Task.Run` 异步回填连接名称并用 `refreshingNames` 守卫避免触发多余状态查询。

## 验证

- `cargo test --manifest-path apps/desktop/Cargo.toml --lib -- --skip real_node_dsh_web_fetch_hot_switches_http_and_socks5_without_leaking_real_password`：139 passed, 0 failed, 2 ignored（含 10 项新增专项回归测试，覆盖 A1/Q2/B5/B6/B7/B8/B9/B10/B15；`real_node_dsh_web_fetch` 需工作区安装 `node_modules` 故于隔离 worktree 跳过）。
- `node --test apps/node/tests/desktop-windows-host.test.mjs`：1 passed, 0 failed, 1 skipped（macOS 宿主跳过 Windows 计划任务真机用例）。
- `python3 -m pytest -q tests/unit/test_desktop_packaging.py -k "not test_build_graph_closes_multi_version_hoists_and_dsh_web_zod_edge"`：13 passed, 0 failed。
- `NANO_TEST_BASE_REF=origin/develop python3 -m pytest -q tests/contract/test_test_naming_and_size_contract.py`：2 passed, 0 failed。
- `git diff --check`：无格式问题。
