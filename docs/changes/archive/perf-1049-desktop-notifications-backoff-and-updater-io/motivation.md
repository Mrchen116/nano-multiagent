# perf-1049: Desktop 后台通知退避、Toast XML 控制符过滤与更新器异步磁盘 I/O 优化

## Relations

- Depends on: 无
- Blocks: 无
- Related: `feat-999`, `bugfix-1008-desktop-system-actions`

## 原始诉求

> Phase 2 Master Audit Ledger Item 22 (`perf` full):
> - `DESK-7` (#12): Windows native Toast notifications silently drop whenever message preview contains XML 1.0 illegal control characters (e.g. ANSI `\x1b`). Strip XML 1.0 illegal control bytes in `windows_notify::xml_escape` so ANSI escape sequences don't drop Windows Toasts.
> - `DESK-13` (#12): Notification daemon loops `POST /im/v1/auth/refresh` every flat 2 seconds forever while offline and re-fetches `/auth/me` + `/team/members` every 2s during WS `429` cooldowns. Add exponential backoff `2s -> 30s` on offline `stream_credentials`/WS failures + reuse verified `(user, team_role)` during `ticket_after` 429 cooldowns in `notifications.rs`.
> - `DESK-6c` (#12): Replace raw `fs::rename` with `crate::file_io::rename_with_retry` at `updater.rs:718, 765` so transient Windows Defender / indexer file locks do not discard verified downloads or abort bundle promotion.
> - `DESK-14a` (#12): Multi-hundred-MB synchronous SHA-256 hashing & disk writes on Tokio worker threads in `updater.rs` and `updater/installer_download.rs`. Offload blocking `file_sha256` & archive disk I/O to `tokio::task::spawn_blocking`.

## 澄清记录

- **Q1**：`notifications.rs` 在 `/im/v1/auth/ws-ticket` 返回 `429 Too Many Requests`（`ticket_after` 冷却期）期间，是否仍须保持 HTTP `/im/v1/sync` 快照同步？文件改动范围是否严格限定在 `notifications.rs`、`updater.rs` 与 `updater/installer_download.rs`？
  **A**：确认保持 `ticket_after` 冷却期间的 HTTP `/im/v1/sync`（及管理员待审批成员同步）语义不变，通过复用该会话已核验的 `(access_token, user)` 避免重复请求 `/im/v1/auth/me` 并将冷却轮询间隔收敛至 `min(剩余冷却时间, 10s)`；代码修改严格限定于 `apps/desktop/src/notifications.rs`、`apps/desktop/src/updater.rs` 与 `apps/desktop/src/updater/installer_download.rs`。

## 现状痛点

基于 `origin/develop`（`04a90a67d`）对 `apps/desktop` 常驻后台守护任务与更新器下载链路的审计及本机基准实测，当前存在四项性能与可靠性退化：

| 痛点编号与位置 | 当前基线表现（`origin/develop` @ `04a90a67d`） | 用户侧与运行时后果 |
|---|---|---|
| `DESK-13` 离线固定轮询（`notifications.rs:1327-1333, 1393-1419`） | `StreamRetry::delay()` 恒定 `2.0 s` 无退避；断网或远端 IM 不可达时每 2 秒请求 `POST /im/v1/auth/refresh`（抢占 `HostSharedState::refresh_lock`），达 **30 次/分钟（1,800 次/小时）** | 笔记本休眠唤醒无网或最小化到托盘离线期间持续唤醒网络栈与 CPU，反复争抢会话刷新互斥锁 |
| `DESK-13` WS `429` 冷却期重复鉴权（`notifications.rs:1417-1468`） | `ticket_after` 生效期间仍每 `2.0 s` 清空 `retry.token` 并重拉 `GET /im/v1/auth/me` + `GET /im/v1/team/members?status=pending` + `GET /im/v1/sync`，管理员会话达 **90 次 HTTP 请求/分钟**（普通成员 **60 次/分钟**）；若 `429` 未附带 `Retry-After` 头还会每 2 秒继续打 `POST /im/v1/auth/ws-ticket` | 在服务端已明确限流时制造额外高频 HTTP 负载，加剧限流恢复延迟 |
| `DESK-14a` Tokio 工作线程同步哈希与写盘（`updater.rs:637, 662, 691, 1711`；`installer_download.rs:140-166, 191, 222`） | 在 `async fn` 内直接调用阻塞式 `file_sha256` 与 `std::fs::File::write_all`。本机 Apple Silicon 实测：`64 MiB` 热更新包同步写盘+SHA-256 阻塞 **489.8 ms**（重读校验 **29.4 ms**），`200 MiB` 原生安装包同步写盘+SHA-256 阻塞 **1,129.2 ms**（热缓存重读校验 **99.9 ms**，Windows 冷盘 NTFS + Defender 实时扫描下达 **300–800+ ms**） | 阻塞 Tokio 异步工作线程，拖慢同进程的 `/desktop/v1/*` 本地桥接、`/im/*` 代理转发与主窗口 WebView 静态资源响应 |
| `DESK-6c` 裸 `fs::rename` 遇瞬时文件锁失败（`updater.rs:718, 765`） | `download_verified_file`（`718` 行）与 `unpack_staged_hot_bundle_blocking`（`765` 行）直接调用 `std::fs::rename`；`718` 行失败时立即执行 `fs::remove_file(&part_path)` | Windows Defender 或索引服务短暂持有新落盘 `.tar.gz`/解压目录句柄（`ERROR_ACCESS_DENIED (5)` / `ERROR_SHARING_VIOLATION (32)`）时直接删除已完整下载且 SHA-256 校验通过的归档，迫使全量重下 |
| `DESK-7` Windows Toast 非法 XML 控制符静默丢弃（`notifications.rs:1034-1047, 1114`） | `windows_notify::xml_escape` 仅转义 `& < > " '`，未剔除 XML 1.0 非法控制字符（`< 0x20` 除 `\t \n \r` 外及 `U+FFFE`/`U+FFFF`）；含终端 ANSI 转义码（如 `\x1b[32m`）的预览导致 WinRT `XmlDocument::LoadXml` **100% 返回 `Err`** | Agent 输出含终端颜色控制码或控制字符时，Windows 桌面原生通知被静默丢弃（macOS 则正常送达） |

## 目标状态

1. **后台通知守护指数退避与 `429` 冷却复用（`DESK-13`）**：
   - 连续鉴权、票据获取或 WebSocket 建连失败（含握手后未收到任何有效帧且 `< 5s` 立即断开的异常闪断）采用带抖动的有界指数退避（基准 `2s -> 4s -> 8s -> 16s -> 30s`，±15% 抖动），离线稳态 `POST /im/v1/auth/refresh` 频率从 **30 次/分钟降至 ~2 次/分钟（降幅 ≥ 93%）**；
   - WebSocket 正常建连并稳定工作（收到任意有效帧或持续连接 `>= 5s`，含服务端主动发送 `membership_changed` / `resync_required` 触发的正常重连）或 `session_rx.changed()` 切换会话/重新登录时，退避计数立即归零；
   - `WS_TICKET` 返回 `429` 时（若无 `Retry-After` 头则默认冷却 `10s`，有头时限制在 `1..=60s`），在 `ticket_after` 有效期内复用已核验的 `(access_token, user)`（**0 次**冗余 `/im/v1/auth/me` 请求），并以 `min(剩余冷却时间, 10s)` 轮询同步 HTTP 会话快照，使限流期 HTTP 请求量从 **60–90 次/分钟降至 6–12 次/分钟（降幅 ≥ 86%）**，且冷却到期瞬间准时重试升级 WebSocket。
2. **Windows Toast XML 1.0 合法字符保证（`DESK-7`）**：
   - 提取跨平台可测的 Toast XML 转义函数，在实体转义前剔除所有 XML 1.0 非法码位（`0x00..=0x08`、`0x0B`、`0x0C`、`0x0E..=0x1F` 及 `U+FFFE`、`U+FFFF`），保留 `\t`、`\n`、`\r`、多语言文本与 emoji，使含 ANSI 控制码消息的 XML 解析失败率降至 **0%**。
3. **更新器零异步线程阻塞磁盘 I/O 与 Windows 重命名重试（`DESK-14a`、`DESK-6c`）**：
   - `updater.rs`（`check_for_updates` 安装包缓存校验、`download_verified_file` 缓存命中校验、流式写盘、增量 SHA-256 与重命名）与 `updater/installer_download.rs`（`download` 缓存命中校验、`receive` 分块写盘、落盘后 `file_sha256` 与重命名）全部卸载至受控 `tokio::task::spawn_blocking` 任务，Tokio 异步工作线程上的大文件同步读写与整包 SHA-256 耗时降至 **0 ms**；
   - 取消下载（`cancel_rx` 或切服）在 `async fn` 返回前确保后台写盘句柄已刷盘关闭，100% 保持 Windows 安装包断点续传已落盘前缀字节与文件句柄安全；
   - `updater.rs:718, 765` 统一改用 `crate::file_io::rename_with_retry`，消除 Windows 杀毒/索引瞬时文件锁导致的重命名失败与已校验归档误删。

## 用户侧验收标准（不变性）

本次变更优化桌面宿主后台重连退避、跨平台异步磁盘 I/O 与 Windows 原生通知控制字符兼容，用户侧交互入口、未读角标汇总、通知过滤规则以及自动/手动更新体验与现行契约保持一致。

### Requirement: 后台通知守护在离线、限流与会话切换下保持实时未读同步与即时恢复

#### Scenario: 断网期间低频退避并在恢复联网或切换团队后正常重连
- **GIVEN** 用户已登录 Crewden Desktop 且客户端驻留后台或托盘
- **WHEN** 电脑断网或远端 IM 服务暂时不可达，随后网络恢复，或用户主动切换至另一已登录团队
- **THEN** 断网期间客户端按有界指数退避抑制后台高频请求、不退回登录页；切换团队时无需等待旧连接退避延迟即刻发起新会话连接，联网恢复后自动恢复实时消息通知与未读角标更新，与变更前一致

#### Scenario: WebSocket 票据限流冷却期间继续同步未读状态并在到期后恢复实时流
- **GIVEN** 服务端对 `/im/v1/auth/ws-ticket` 返回 `429 Too Many Requests`
- **WHEN** 客户端处于限流冷却窗口内并最终到达冷却截止时间
- **THEN** 冷却期间仍通过低频 HTTP 同步维持会话未读数（及管理员待审批申请提醒）且不重复请求个人资料接口，冷却到期后立即恢复 WebSocket 实时订阅，与变更前一致

### Requirement: 桌面原生通知在含终端控制字符消息下可靠送达且遵循既有过滤规则

#### Scenario: Agent 回复含 ANSI 转义字符时正常呈现原生通知且只读/静音过滤不变
- **GIVEN** Desktop 主窗口未聚焦目标会话
- **WHEN** 收到符合提醒资格的 Agent 回复或外部消息（含携带 `\x1b[32m` 等终端控制字符与 `< > & " '` 特殊字符的正文），或收到静音会话非 `@提及` 消息、只读观察会话事件
- **THEN** 符合资格的消息在桌面系统通知中正常显示可读标题与正文且点击可定位目标会话/话题（Windows 不因控制字符静默丢失），静音非提及与只读观察会话仍不弹出通知、不增加未读角标，与变更前一致

### Requirement: 桌面热更新与原生安装包后台下载校验不阻塞主窗口且保持断点续传与防锁重试

#### Scenario: 后台下载与校验大体积热更新包或安装包期间主窗口与本地接口响应流畅
- **GIVEN** 客户端正在后台下载、校验或复用本地已缓存的热更新归档或平台安装包
- **WHEN** 用户在主窗口浏览会话、切换页面或触发本地 `/desktop/v1/*` 与 `/im/*` 请求，或 Windows 安全软件短暂扫描刚落盘的更新文件
- **THEN** 主窗口与本地请求不被后台磁盘写入或 SHA-256 校验阻塞，瞬时文件占用经自动重试平滑完成落盘而不会误删已校验包，校验失败的文件仍被严格拦截并提示错误，与变更前一致

#### Scenario: 原生安装包下载中断或取消后保留已接收字节并支持断点续传
- **GIVEN** 客户端正在从支持 `Range` 的受信发布源下载平台安装包
- **WHEN** 下载中途网络闪断或用户取消后再次触发下载
- **THEN** 已写入磁盘的前缀字节完整保留且文件句柄干净释放，重试时按字节偏移续传并在整包 SHA-256 校验通过后就绪，与变更前一致

## 影响范围

- `apps/desktop/src/notifications.rs`（`escape_toast_xml` / `windows_notify::xml_escape`、`StreamRetry` 退避与 `ticket_after` 凭据缓存、`run_single_session_stream` 状态流转与单测）
- `apps/desktop/src/updater.rs`（`check_for_updates` 异步安装包缓存校验、`download_verified_file` 异步写盘/哈希与 `rename_with_retry`、`unpack_staged_hot_bundle_blocking` `rename_with_retry` 与单测）
- `apps/desktop/src/updater/installer_download.rs`（`download` 与 `receive` 阻塞磁盘 I/O 及 `file_sha256` 卸载至 `spawn_blocking`，保持既有续传/取消单测契约）

## 迁移与回滚策略

- **零状态迁移**：不改变任何本地配置文件格式（`sessions.json`、`updater-prefs.json`、`ui-active.json`）、HTTP/WebSocket 线级协议或缓存文件命名，升级后即时生效。
- **降级与回滚**：如发现任何边缘网络环境下重连延迟异常或文件写盘回归，可直接整单回滚该 Rust 提交，不影响用户已有会话、缓存归档或本机节点运行状态。
