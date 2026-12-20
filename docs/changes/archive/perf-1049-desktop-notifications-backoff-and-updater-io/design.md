# perf-1049: Desktop 后台通知退避、Toast XML 控制符过滤与更新器异步磁盘 I/O 优化 — 技术方案

> 对齐: motivation.md v1

## Changelog

## 现状分析

### 涉及范围

- [`apps/desktop/src/notifications.rs`](../../../../apps/desktop/src/notifications.rs)：承载桌面常驻 `/im/ws/user` 实时通知与未读角标守护任务（`spawn_notification_daemon`、`run_single_session_stream`、`StreamRetry`），以及 macOS / Windows 原生系统通知投递（`windows_notify::xml_escape`、`send_native_toast`）。
- [`apps/desktop/src/updater.rs`](../../../../apps/desktop/src/updater.rs)：承载桌面热更新归档与外层宿主安装包的版本检查（`check_for_updates`）、流式下载与完整性校验（`download_verified_file`）及热更新归档解包提升（`unpack_staged_hot_bundle_blocking`）。
- [`apps/desktop/src/updater/installer_download.rs`](../../../../apps/desktop/src/updater/installer_download.rs)：承载外层平台安装包（`.exe` / `.dmg`）支持 HTTP `Range` 断点续传、HTML 错误页识别、有界重试与整包 SHA-256 校验的下载器。

### 既有约束

- **架构与文件边界**：遵循 [`SPEC.md`](../../../../SPEC.md) 与 [`docs/specs/im/desktop-client.md`](../../../specs/im/desktop-client.md)，桌面宿主仅管理本地 WebView、托盘、通知、更新与节点子进程桥接，不引入任何新 crate 或修改 `apps/desktop/Cargo.toml`，仅改动上述 3 个 Rust 源文件。
- **限流窗口同步不变量**：`notifications.rs:1446-1450` 在 `/im/v1/auth/ws-ticket` 返回 `429`（`ticket_after` 生效）期间故意继续执行 HTTP `/im/v1/sync` 以维持未读角标最新；优化不得跳过限流期的 HTTP 快照同步，只能消除冗余 `/im/v1/auth/me` 调用并拉长限流期轮询间隔。
- **取消后断点续传句柄安全**：`updater/installer_download/tests.rs:148-182` 要求在 `on_progress` 回调内同步触发 `cancel_rx` 并待 `download(...).await` 返回 `Err((_, "cancelled"))` 后，调用方立即读取 `.part` 文件即可获得已报告进度的精确字节，且随后立即重试打开同一 `.part` 不会在 Windows 上遭遇残留文件句柄共享冲突。

### 可复用能力

- **复用 [`apps/desktop/src/file_io.rs`](../../../../apps/desktop/src/file_io.rs) `rename_with_retry`**：已针对 Windows `ERROR_ACCESS_DENIED (5)`、`ERROR_SHARING_VIOLATION (32)`、`ERROR_LOCK_VIOLATION (33)` 实现 `[25, 50, 100, 200, 400, 800] ms` 有界退避重命名（已在 `installer_download.rs:227`、`config.rs:1231` 等处使用），直接在 `updater.rs:718, 765` 接入。
- **复用已引入依赖 `rand = "0.8"` 与 `tokio::task::spawn_blocking`**：`apps/desktop/Cargo.toml` 已包含 `rand`、`bytes`、`sha2` 与 `tokio` `full` 特性，无需新增外部依赖即可实现退避抖动与单任务阻塞写盘通道。

### 相关历史

- `feat-999`：建立 Solo 本机托管团队与多团队通知隔离、`StreamRetry` 的 `ticket_after` 限流保护注释及安装包断点续传。
- `bugfix-1008-desktop-system-actions`：确立触及桌面原生系统交互模块时的 7 列《桌面原生验收表》门禁记录规范。

## 架构总览

本方案在 `apps/desktop` 内部做两处纯运行时治理，不改变跨进程或跨端协议：

1. **通知守护层（`notifications.rs`）**：将 `StreamRetry` 从无状态固定 2 秒计时器升级为「区分失败退避与限流冷却」的状态机，并把 Toast XML 转义提炼为跨平台纯函数过滤 XML 1.0 非法控制码位。
2. **更新器 I/O 层（`updater.rs` + `updater/installer_download.rs`）**：把所有 `async fn` 中的大文件 `file_sha256`、流式写盘与 `rename_with_retry` 收敛进受控的 `tokio::task::spawn_blocking` 生命周期，并通过先写盘确认再回调进度、返回前等待阻塞写盘任务退出的契约确保取消与续传零竞态。

## 关键决策

1. **提炼跨平台 `escape_toast_xml` 纯函数，在实体转义前剔除 XML 1.0 非法字符（`DESK-7`）。**
   - **理由**：WinRT `XmlDocument::LoadXml` 严格校验 XML 1.0 `Char` 集合，Rust `char` 已天然排除 UTF-16 代理项，剩余非法码位精确为 `(ch < '\u{20}' && !matches!(ch, '\t' | '\n' | '\r')) || matches!(ch, '\u{FFFE}' | '\u{FFFF}')`。将该函数放在非 `#[cfg(target_os = "windows")]` 作用域并由 `windows_notify::xml_escape` 调用，可在 macOS / Linux / Windows 常规 `cargo test` 中持续覆盖 ANSI 转义序列与控制字节回归。
   - **拒绝备选**：仅剥离 `\x1b`（遗漏 `\x07` 响铃、`\x08` 退格、`\x00` 等其他终端控制字节，仍会导致 `LoadXml` 失败）。
   - **风险**：无；合法换行 `\r`/`\n` 与制表符 `\t` 完整保留。

2. **`StreamRetry` 引入有界指数退避（`2s -> 30s` 含抖动）与 `ticket_after` 期间的已核验用户缓存及 `10s` 冷却轮询（`DESK-13`）。**
   - **理由**：
     - 连续失败退避：当 `stream_credentials`、`WS_TICKET`、WebSocket 握手失败，或握手后未收到任何有效帧且连接存活 `< 5s` 即断开时，递增 `consecutive_failures`；基准延迟为 `min(2s * 2^(failures - 1), 30s)`（即 `2s, 4s, 8s, 16s, 30s`），叠加 `[0.85, 1.15]` 随机抖动避免多客户端齐步重试。当 WebSocket 收到任意有效帧（`pong`、服务端控制帧或业务事件）或稳定存活 `>= 5s` 后重置 `consecutive_failures = 0`；外层 `session_rx.changed()` 切换团队/会话时重建 `StreamRetry::default()` 立即重连。
     - `429` 冷却优化：`WS_TICKET` 返回 `429` 时记录 `ticket_after`（解析 `Retry-After` 秒数并裁剪至 `1..=60s`，缺省头时默认 `10s`），并将本次已通过 `/im/v1/auth/me` 或刷新验证的 `user: Value` 与 `token` 一并缓存在 `StreamRetry`。在 `ticket_after > now` 期间，后续循环直接复用缓存的 `(token, user)` 跳过 `/im/v1/auth/me`（若 `stream_read` 遇 `401` 刷新了 `token` 则同步更新缓存，若 `/sync` 失败则清理缓存并计入失败退避），且 `delay()` 对活跃 `ticket_after` 采用 `(at - now).min(Duration::from_secs(10))`，兼顾限流降载与到期准时升级。
   - **拒绝备选**：`ticket_after` 期间完全睡眠不跑 `/im/v1/sync`（违背 `notifications.rs:1446` 限流期间维持 HTTP 未读快照的设计契约）。
   - **风险**：若管理员角色在最多 60 秒的 `429` 窗口内发生变更，角色缓存最迟在 `ticket_after` 到期或 `401` 刷新时即时更新，完全满足通知提醒一致性。

3. **`updater.rs` 以单次 `spawn_blocking` 写盘哈希工作协程卸载 `download_verified_file` 与 `check_for_updates` 同步 I/O，并在两处重命名接入 `rename_with_retry`（`DESK-14a`、`DESK-6c`）。**
   - **理由**：
     - `check_for_updates` 检查已缓存安装包时，将 `is_file()` + 文件长度预检 + `file_sha256` 放入 `tokio::task::spawn_blocking`，长度不符时 O(1) 短路，避免在 Tokio 线程同步读取 200 MB 安装包；
     - `download_verified_file` 的命中预检同样放入 `spawn_blocking`（先核对 `expected_size` 再算 `file_sha256`）；流式下载阶段启动单个 `spawn_blocking` 写盘任务持有 `(fs::File, Sha256)`，异步循环每收到一块 `bytes::Bytes` 通过有界通道交由该阻塞任务完成 `hasher.update` 与 `write_all` 并等待该块确认后再触发 `on_progress`，流结束时由同一阻塞任务完成 `flush`、句柄释放、SHA-256 比对与 `crate::file_io::rename_with_retry(&part_path, dest_path)`；取消或网络错误时关闭通道并 `.await` 阻塞任务清理 `.part` 后再返回；
     - `unpack_staged_hot_bundle_blocking`（已在 `spawn_blocking` 内运行）第 765 行同步将 `fs::rename(&app_extract, &version_stage)` 替换为 `crate::file_io::rename_with_retry`。
   - **拒绝备选**：逐块调用 `tokio::fs::File::write_all`（每 16 KB chunk 触发一次缓冲区拷贝与阻塞池调度，且 `Sha256::update` 与 `rename_with_retry` 仍需额外卸载）。

4. **`updater/installer_download.rs` 将缓存校验、分块写盘与整包校验/重命名卸载至 `spawn_blocking`，严格保持「落盘确认后再回调进度、退出前等待句柄关闭」契约（`DESK-14a`）。**
   - **理由**：在 `download` 中将初始 `dest` 缓存命中校验（`metadata` + `file_sha256`）与下载完成后的整包 `file_sha256(&part)` + `rename_with_retry(&part, dest)` 放入 `spawn_blocking`；在 `receive` 中使用单个 `spawn_blocking` 写盘器顺序执行 `fs::OpenOptions::open`、每块 `write_all` 与结束 `flush`，且每次写盘确认返回后才在异步侧调用 `progress(received)`。当外层 `tokio::select!` 因 `cancel_rx` 中止 `transfer` future 时，通过析构通道发送端并在 `select!` 之后 `.await` 写盘器 `JoinHandle`（或由封装结构显式汇合），确保返回 `Err((_, "cancelled"))` 前文件句柄 100% 关闭、已报告字节 100% 可读。
   - **拒绝备选**：使用带内存缓冲的异步延迟刷盘而先更新 `progress`（会破坏取消后立刻读取 `.part` 字节数等于最后一次 `progress` 值的既有单测与续传契约）。

## 接口与数据流

### 1. `notifications.rs` 内部结构与流程

- **XML 1.0 安全转义**：
  - `fn escape_toast_xml(input: &str) -> String`：过滤 `(ch < '\u{20}' && !matches!(ch, '\t' | '\n' | '\r')) || matches!(ch, '\u{FFFE}' | '\u{FFFF}')`，其余字符将 `& < > " '` 转义为标准 XML 实体；`#[cfg(target_os = "windows")] windows_notify::xml_escape` 直接委托此函数。
- **`StreamRetry` 状态转换**：
  - 字段：`token: Option<String>`、`verified_user: Option<Value>`、`ticket_after: Option<tokio::time::Instant>`、`consecutive_failures: u32`。
  - 纯函数：`fn backoff_base_delay(consecutive_failures: u32) -> Duration`（`0 => 2s`，`n >= 1 => min(2 << (n - 1).min(4), 30)s`）与 `const TICKET_COOLDOWN_POLL: Duration = Duration::from_secs(10)`。
  - `StreamRetry::delay_at(&self, now: Instant, jitter_factor: f64) -> Duration`：
    - 若 `consecutive_failures == 0` 且 `ticket_after` 处于未来（`at > now`）：返回 `(at - now).min(TICKET_COOLDOWN_POLL)`；
    - 否则按 `backoff_base_delay(consecutive_failures)` 乘以抖动因子（生产调用采样 `0.85..=1.15`）得到睡眠时长；若同时存在 `ticket_after > now`，当 `consecutive_failures > 0` 时取较大值避免限流期高频撞墙。
  - 凭据复用：当 `ticket_after > now` 且 `(retry.token, retry.verified_user)` 均存在且 `user["id"] == active.session.user_id` 时，直接复用而不发 `GET /im/v1/auth/me`；若后续 `stream_read` 因 `401` 刷新了 token 或 `/im/v1/sync` 失败，则同步更新 token 或清空 `verified_user`。

### 2. `updater.rs` 与 `updater/installer_download.rs` 阻塞 I/O 卸载流

```mermaid
sequenceDiagram
    participant Async as Tokio Async Task
    participant Block as spawn_blocking Writer/Verifier
    participant Disk as OS Filesystem

    Async->>Block: 1. verify_cached_file (size + file_sha256)
    Block->>Disk: metadata + sequential read
    Block-->>Async: Hit / Miss
    loop HTTP response chunks (Miss)
        Async->>Block: Chunk(Bytes) + oneshot ack
        Block->>Disk: write_all (+ Sha256::update for hot bundle)
        Block-->>Async: Ack Ok(())
        Async->>Async: check epoch/cancel & report on_progress
    end
    alt Transfer completed
        Async->>Block: Finalize (flush + close + verify SHA-256 + rename_with_retry)
        Block->>Disk: flush, drop(File), rename_with_retry
        Block-->>Async: Ok / VerificationError
    else Cancelled or Network Error
        Async->>Block: drop(cmd_tx) & await JoinHandle
        Block->>Disk: drop(File) (+ remove .part for non-resumable hot bundle)
        Block-->>Async: Closed cleanly before async fn returns
    end
```

该时序保证任意时刻 Tokio 异步工作线程不执行阻塞文件读写、整包哈希或带 `thread::sleep` 的重命名重试，同时保证 `async fn` 返回后不存在悬空打开的文件句柄。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| `Web` | `platform-exempt` | 仅优化桌面 Rust 宿主后台通知守护退避、Windows Toast XML 转义与桌面更新器本地磁盘 I/O，不触及 `src/IM/frontend` 或 Web 协议消费 | 无 |
| `Desktop (macOS)` | `native-sync` | 共享 `apps/desktop/src/{notifications.rs,updater.rs,updater/installer_download.rs}` 的后台离线指数退避、`429` 冷却缓存与更新器 `spawn_blocking` 异步磁盘 I/O | M1 `cargo test --manifest-path apps/desktop/Cargo.toml` 及 `review.md` 桌面原生验收表（`通知`） |
| `Desktop (Windows)` | `native-sync` | 同上，并修复 Windows Toast `xml_escape` XML 1.0 控制字符静默丢通知及 `updater.rs` `rename_with_retry` 防 Defender 文件锁失败 | M1 `cargo check --target x86_64-pc-windows-gnu --tests`、`cargo test` 及 `review.md` 桌面原生验收表（`通知`） |
| `iOS` | `platform-exempt` | 原生 SwiftUI 客户端不使用 Tauri 桌面宿主通知守护与桌面更新器，无共享契约或服务端事件变更 | 无 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | `apps/node` 运行时与 CLI 生命周期不涉及桌面宿主通知流或 Tauri 更新器下载链路 | 无 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| G1：代码正确性、性能退避/异步 I/O 与契约核对 | 1. `escape_toast_xml` 是否完整剔除 XML 1.0 非法控制码位且保留合法换行/实体转义？<br>2. `StreamRetry` 是否在离线失败时按 `2s -> 30s` 退避、在 `ticket_after` 期间复用已核验用户并维持 `<=10s` `/im/v1/sync`、在健康连接或切会话时即时重置？<br>3. `updater.rs` 与 `installer_download.rs` 是否消除 Tokio 异步线程上的同步 `file_sha256`/写盘并在取消返回前安全关闭文件句柄、两处 `fs::rename` 是否已替换为 `rename_with_retry`？<br>4. Windows 条件编译（`windows` 0.61 特性）与桌面原生验收表（`通知`）是否闭合且 `no spec delta` 成立？ | `change-code-review`、`performance-review`（Stage 4 独立审查） | 独立审查 `origin/develop...HEAD` diff；运行 `cargo test --manifest-path apps/desktop/Cargo.toml`、`cargo check --manifest-path apps/desktop/Cargo.toml --target x86_64-pc-windows-gnu --tests`、`check_desktop_acceptance.py`、`check_platform_parity.py` 与 `./scripts/docs-check`；核对 `review.md` 中 `通知` 双端《桌面原生验收表》 |

**关键旅程录屏**: 不录：本次为桌面宿主后台守护进程退避、XML 控制符转义与更新器磁盘 I/O 线程卸载优化，无任何前端界面布局、视觉样式或交互路径变更。

## 契约层增量 (delta-spec)

- IM Desktop Client（[`docs/specs/im/desktop-client.md`](../../../specs/im/desktop-client.md)）：`no spec delta`。现行契约第 58 行已要求“后台守护进程按退避策略抑制死循环刷屏”，第 98 行与第 113–114 行已要求后台静默下载与完整性校验不阻塞主窗口交互，第 122 行已要求 macOS 与 Windows 原生通知按统一资格送达，第 208 行已要求 Windows 原生安装包断点续传；本单使宿主实现严格兑现既有契约与性能目标，不改变外部消费者保证。

## 风险与回退

- **取消下载时的文件句柄生命周期风险**：若 `tokio::select!` 取消下载分支后后台 `spawn_blocking` 仍持有 `.part` 写句柄，Windows 下紧接的重试或清理可能报共享冲突。通过在写盘封装退出时关闭命令通道并显式 `.await` 阻塞任务 `JoinHandle` 彻底消除该竞态，由 `installer_download` 既有取消续传单测与新增并发断言守护。
- **限流与离线叠加状态风险**：若 `ticket_after` 期间本机断网，`/im/v1/sync` 或 token 刷新失败将清空缓存凭据并计入 `consecutive_failures` 退避，避免断网时卡死在无退避循环；回退可直接还原单次提交，零持久化副作用。

## 一次性部署迁移

无

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻服务（桌面宿主进程内模块，通过 `cargo test` 回环桩与 `x86_64-pc-windows-gnu` 交叉类型检查验证） | 无 | 无 | `cargo test --manifest-path apps/desktop/Cargo.toml` |

**Review 驱动方式**: 在本 unit worktree 执行 `cargo test --manifest-path apps/desktop/Cargo.toml`（覆盖新增的 `escape_toast_xml` 控制字符单测、`StreamRetry` 指数退避/限流冷却/凭据复用单测、更新器异步缓存校验与取消句柄释放单测及既有 `installer_download` 断点续传套件）与 `cargo check --manifest-path apps/desktop/Cargo.toml --target x86_64-pc-windows-gnu --tests`，并运行 `check_desktop_acceptance.py`、`check_platform_parity.py`、`./scripts/docs-check` 核验门禁与《桌面原生验收表》。

**验收前置**: 无

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 通知退避、Windows Toast XML 控制符过滤与更新器异步 I/O | 无 | P1 | `apps/desktop/src/notifications.rs`、`apps/desktop/src/updater.rs`、`apps/desktop/src/updater/installer_download.rs` | `[reviewer]` 离线退避、会话切换即时重连、`429` 冷却期间低频 `/im/v1/sync` 同步、含 ANSI 控制符消息的 XML 合法转义及热更新/安装包断点续传行为均与 `motivation.md` 不变性要求一致；`review.md` 完整记录 `通知` 双端《桌面原生验收表》。<br>`[worker]` `notifications.rs` 完成 `escape_toast_xml` 与 `StreamRetry` 指数退避/`ticket_after` 用户缓存；`updater.rs` 与 `installer_download.rs` 完成 `file_sha256`/流式写盘/`rename_with_retry` 的 `spawn_blocking` 卸载且取消时句柄安全汇合；新增定向单测且 `cargo test --manifest-path apps/desktop/Cargo.toml`、`cargo check --manifest-path apps/desktop/Cargo.toml --target x86_64-pc-windows-gnu --tests`、`./scripts/docs-check`、`check_platform_parity.py` 全部通过。 |
