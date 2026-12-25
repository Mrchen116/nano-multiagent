# perf-1162 在 Mini 构建正式 Mac 候选

对齐 [motivation](motivation.md)，与 perf-1160 并行。仅实施 Mac 候选，Node 并行由 perf-1160 负责。

## Changelog

## 现状分析

### 涉及范围

63c005daa 上 node-release.yml 的 source 校验明确版本、源码与镜像，desktop-candidate.yml 为 PR 和发行共用，两个 package 开关仅对 PR 生效。正式发行有两个 macos-15 作业，分别打包与运行 mac-wire.sh。sign-macos 等 desktop 成功后按固定名称下载，verify-macos 校验最终签名包，publish 汇总各平台并匿名验证。固定名称不足以区分重跑。

### 既有约束

[桌面客户端](../../specs/im/desktop-client.md) 要求 macOS 15 arm64 实际可安装，默认未经公证，选择公证必须完成保护环境签名、公证、装订和 Gatekeeper 验证。唯一生产 IM 与 Gateway 共用 Mini，不能在此注册公开仓库 runner，也不能复用生产 Tunnel 或开放公网收包端口。

### 可复用能力

只读现场为 Mini 26.5.2、Tailscale Running、NanoCI APFS 外盘约 455 GiB 可用、IM health 200。已有 nanoci、nanodesktop、nanoarchive 和 PR 控制器，未见独立发行账户或目录。主仓公开，变量名清单仅统计配置与 MINI_IOS_ENABLED，无发行凭据。未发现获准复用的私有对象存储或私有工作流。PR 的 Guard.begin/end、worker 租约、UUID 及沙箱可扩展；Guard.check 在单任务时跳过部分持续监测，发行须单独强制。PR 的成功信号无法传包。

### 相关历史

perf-1160 [R1-C1](../perf-1160-release-routing/design-review.md) 要求传输、身份绑定、隔离演练及唯一晋级。外盘 PR 51706125443 只证明当时 PR 成功。perf-1157 和 bugfix-1159 的 PR 账户、缓存和回执不作为发行信任根。[六次发行](../perf-1160-release-routing/baseline.md) 中的长尾包含 Mac 空排队和独立发布失败，保留两类分母。

## 架构总览

source 后 Windows、Mac 选路、Node 各自开始。正式 desktop 可复用工作流保留 Windows 作业，调用端增加只读 Ubuntu 协调、云 Mac 及唯一来源输出。mac-15 在获知路线后跑原合约并按需复验 Mini 实际 DMG。签名和发布按同一获准 ID 取包。未配置时原云路径仍有效。PR 和 desktop 独立 dispatch 不联系 Mini 发行端。

## 关键决策

1. 推荐现有 Tailscale 私网直传，不存入第三方中转。仅协调作业用受保护环境的短期、一次性、预授权、专属标签入网密钥，ACL 只允许该标签访问 Mini 专用端口，禁止横向访问。服务只绑定 Mini 的 Tailscale 地址，双向 TLS 证书分别保存在受保护环境和受信控制器，双方固定 CA 和端点身份。构建进程无权读证书、控制目录或 GitHub 凭据。配置为必需前提，不能把现有客户端视为已授权。一次性入网凭据须每次预置，用尽时走云。
2. 无公网监听、无公开中转链接、无 PR 缓存。既有正式工作流将合格候选上传本次 Actions artifact，沿用原可见性。传输身份只用于本次协调，不赋予发布权限。预置授权未获确认，不能写 ACL、生成凭据、创建账户、改服务或发版。
3. 发行源限定为受信 develop 当前固定 workflow SHA 本身，其他历史源码照旧走云。启用须受保护环境只允许 develop，控制端配置明确准入 workflow SHA、仓库 ID、workflow ID、actor 与 triggering_actor ID。独立演练另设只读 workflow ID 与审定 SHA，环境和端口隔离，无签名或发布写入权限。
4. 并行只保留一次 macos-15 合约排队，避免新增候机。原云构建继续在 15 上执行全部验证。mac-15 不另行重建。时长与成本须记录。

## 接口与数据流

### 端点与容量边界

- 受信主账户的 controller.py 持有唯一 Dispatcher.guard，只监听本机受限 Unix socket，不接收私网 HTTP。可选 mTLS 端点以独立非管理传输身份 nanotransfer 运行，只能读取其服务证书和自己的 0700 快照目录。端点无 gh、生产目录或控制器目录访问权。部署须明确授权发行和传输两种身份，现有三个 CI UID 均已分配，不能挪用。未获授权时不启动任何端点。
- 控制 socket 由主控制器创建，父目录禁止其他账户写，ACL 仅传输身份可连接，双方核对 peer UID。仅收固定长度上限的结构化 reserve/start/status/ack，不接受任意路径、命令、网址或 GitHub 请求。控制器在锁外验证 GitHub 运行，再与 Guard.begin 在同锁内兑现预约，监测和租约不依赖网络调用。控制器重启先依现有 recover 撤租、等发行和 PR worker 新心跳与 draining 清零，保留控制器专有持久化的 run/attempt 已用记录，丢失状态不再允许开工。
- nanorelease 的受信 worker 从只读工具目录启动，沙箱内只执行 git 按完整 SHA 浅拉的干净检出，核验 HEAD，保留 .git 供打包器验证。不能沿用 PR 的无 Git tarball 或指向其他位置的 CARGO_TARGET_DIR。构建子进程与其 HOME 均不得读控制 socket、传输 socket 和证书。worker 确认沙箱进程已结束后，在主控制器下发的任务键下，以本机 Unix socket 将规定文件流式写给 nanotransfer。目录 ACL 和双方 peer UID 核验限定 nanorelease 与 nanotransfer，发送固定枚举及有界字节，无路径访问授权。接收方独立计算摘要且按 nonce 独占新建，需同时收到控制器同键成功状态方可晋级。失败、重启、过期和 ACK 都清理快照，受信 worker 自行回收原始 0700 目录。专户内有未回收子进程则失败、隔离并禁止下一任务。

### 调度与传输

- 仅 node-release 的 mac-route 显式读取发行开关，默认 false。选路开关、可信 ref、同 SHA、配置就绪全部满足才进入受保护会话。否则 Ubuntu 输出 cloud。Windows 不依赖选路。协调请求以 repo/run_id/run_attempt/workflow_sha/source_sha/version/image_digest/usage_distribution/macos_distribution 和 256 位 nonce 绑定；统计启用时用 TLS 传递原配置至受隔离进程环境，不进入任务单、参数、日志或工件元数据。控制器从 GitHub API 复核原始运行和活跃 job、事件、身份、分支和 SHA，使用客户端证书认证 source 校验后的输入。每 run/attempt 只受理一个键。
- POST reserve 在协调作业起算 50 秒内返回保留。无身份材料或连接超时且尚未发送 start 时走云，身份验证失败阻断。控制器在 Guard 同锁中登记限时等待标记，等待期间不派新 PR，不停已执行 PR，过期清除；仅所有存量任务及 draining 清零时独占 begin。专用 worker 仅在第二阶段 POST start 确认后执行，失联保留租约期限后清理，start 发出后不明确的超时一律阻断。GET status 只接受同键，完整性失败、测试失败、构建失败与结果不明均阻断。明确生产保护退出且控制器确认进程组回收、无既有失败后才返回 cloud。写入终态后拒绝迟到结果，不自动重派。重启丢失记录时旧 start 禁用，需新 attempt。
- admission 要求生产在线、无维护、健康快照新鲜、空闲和内存压力正常、无 swap 增长、无积压增长、延迟比不超过 1.1、内外盘余量分别大于 32/50 GiB，持续监测沿用 Guard 阈值与停机机制。独立无管理权限 nanorelease 使用独立 0700 目录，校验挂载 UUID、所有权、外盘实际子进程读写，临时 HOME、依赖缓存和源码均按 nonce 重建，工具只读。限制访问生产端口、其他用户目录和凭据。退出回收整个进程组、挂载、工作目录及临时数据。
- 从 desktop-candidate.yml 提取同一受审构建脚本，保留 Node 24.22.1、pnpm 11.7.0、Python 3.12、Rust、最低部署目标、冻结依赖、前端与 Tauri、平台一致性、Cargo、种子统计校验、DMG、安装启动与完整宿主生命周期。mac-15 原样保留 mac-wire.sh true 及两组 ignored；Mini 构建后在 15 复用 distribution.py verify 和宿主 smoke，宿主路径取自 DMG 实际拷贝，校验 Node、CLI、独立 IM 和退出。未签名内测包不得进入正式候选。
- 专户受信 worker 在构建子进程退出后将本任务规定的 DMG、描述符、清单、两份 tar.gz 与按源定义的可选 defaults 以固定文件名逐一无跟随打开，拒绝目录、链接、重复、额外文件和总量超过 4 GiB。经上述受限 socket 交给 nanotransfer 建立只读快照并计算长度、SHA256，经同一身份的 GET manifest 与 GET file 返回键及逐文件数据。Ubuntu 验证键、文件全集、长度、哈希、清单版本、源码、架构、镜像和渠道，ACK 后立即清理，未确认最迟 60 分钟清理。无需解压任意路径。失配不转云。
### 唯一晋级与补跑

- 将正式发行的协调作业从可复用 desktop 移到 node-release.yml 的独立 mac-route，直接 needs source，输出 route、生产 attempt、输入摘要，Mini 胜出还输出不可变 artifact ID 和逐文件哈希。cloud 决定只提供路线，不等待云 Mac，未配置时立即输出 cloud。mac-15 直接 needs [source, mac-route]，收到 cloud 后只跑原合约，不等待云构建，包括云排队超过 45 分钟时。收到 mini 后跑合约并通过 needs 的原生产 attempt、ID 和摘要取包复验。此处取舍为 Mini 成功时合约在其构建后进行，避免并发轮询误认旧结果；云端不推迟 Windows 或 Mac 候机。记录这一串行开销。
- desktop 仍直接 needs source，正式发行仅运行 Windows。新增 mac-cloud 同样调用 desktop-candidate.yml，明确仅构建 Mac，且仅当 mac-route 成功并选 cloud，输出 artifact ID、输入摘要、生产 attempt 和逐文件哈希。PR 和独立 dispatch 入口保持。独立 mac-selected 汇总两路与 mac-15，要求 source 成功、route 决定有效、合约成功、恰有一路产包、另一条符合跳过条件；Mini 强制所验 ID 等于 mac-route 的 ID，云必须在 15 实测通过才上传。未选中、失败和无效输出都不能晋级。sign-macos 保留 desktop 依赖并增加 mac-selected，publish 同样要求 desktop 与 mac-selected 成功，只有无桌面时允许跳过。二者按获准 ID 下载并复核。签名及最终验证也各自输出不可变 ID，按 ID 消费。名称均含 run、生产 attempt、源码和阶段。
- 使用 needs 成功上游的原输出，禁止按名查询最新。下载用本 run 的 artifact ID，结合 API 元数据核对 run、含生产 attempt 的名称、输入及文件摘要。仅补跑零步骤取消的 mac-15 时复用原 mac-route 输出，不需要重新入网。仅重跑签名或 publish 同理。上游重建产生新 ID 后下游必须重新验证，新旧 ID 不同或原输出缺失即阻断。未发布演练使用原 SHA 和只读同构路径，无发布与签名权限。
- 原 Windows、非桌面跳过条件、签名环境、最终 15 公证验证、发布器及匿名下载验证完整保留。perf-1160 的 Node 作业和 publish 准入原样保留，集成时逐项核对。

## 五端对齐矩阵

| 平台 | 处置 | 依据 |
|---|---|---|
| Web | platform-exempt | 保留前端构建和测试 |
| Desktop (macOS) | platform-exempt | 只改交付路径，实物验证 15 安装启动和升级 |
| Desktop (Windows) | platform-exempt | 全部构建、覆盖与卸载检查保留 |
| iOS | platform-exempt | 仅共享调度，既有 PR 不抢占 |
| Node (macOS / Windows / Linux) | platform-exempt | 安装器协议不动，包内版本实测 |

## 本次审查安排

| 编组 | 关键问题 | 能力与阶段 | 证据 |
|---|---|---|---|
| 发行链 | 唯一 ID、认证、兜底与阻断是否闭合 | change-design-reviewer、change-code-review | 工作流真值表、选择性重跑、传输和调度日志 |
| 实物 | Mini 实包能否在 15 运行且生产不中断 | product-journey-review、change-code-review | 同 SHA 实物、原始 job 链接、安装及清理记录 |

无 UI 变化，不录制界面视频。不得以受控测试替代真实 DMG。

## 契约层增量

no spec delta。桌面安装、升级协议、统计配置、公证要求和消费者保证不变。无模型信息变化。新建可选 CI 环境无需迁移历史数据或替换生产配置。

## 风险与回退

关闭入口，排空后撤销发行专用私网权限与凭据，保留 PR 与生产服务。失败不覆盖已有 tag。外盘权限、非 GUI 账户挂载 DMG、私网 ACL、单次入网凭据和 15 实测为独立风险；实际确认前不得启用。

## Runbook for Reviewer

1. 本地用隔离临时目录和 loopback 测试传输协议，真实 TLS 留至获准环境。另 测试预约过期、多 PR、重复键、身份不符、切换、断连、篡改、迟到结果、清理、未启用直达云、云端长排队、仅补跑 15、重建换 ID、控制器重启、越权访问及条件矩阵。核对全量原测试与发布禁止路径。
2. 获授权后在独立 nanorelease 和专用私网端点，用只读 rehearsal workflow 对同一审定 SHA 跑云与 Mini，核对实际跨端传包、版本、最低系统要求、架构、镜像、种子和统计。校验仅专用端口可达、发行进程无证书和生产数据权限。记录外盘读写、PR 先到、生产保护与关停恢复。禁止影响真实生产负载，以隔离快照模拟故障。
3. 在 GitHub macos-15 上下载指定 ID，验证 DMG 内应用、独立 IM、CLI、退出、升级与清理。按既有受保护流程验证公证路径，不越权签名或发版。记录前三次同条件墙钟中位数及全部失败与排队。当前无授权的专户、入网身份与 ACL，实际演练尚不可执行。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M2-offline | 发行预约与可信交接 | Gate 2 | 独立于 perf-1160 | Guard、传输协议、工作流及构建脚本、隔离测试 | [reviewer] 默认云和 PR 不受影响，模拟在跑 PR 优先结束、坏包不能晋级；[worker] 本地目录及 loopback 传输、调度和重跑矩阵通过，无线上写入 |
| M2-mini | Mini 正式候选 | M2-offline、专户与私网授权 | 独立于 perf-1160 开发 | desktop-candidate、node-release、mini_ios、发行传输、实物演练和运维 | [reviewer] 同 SHA 实物在 15 安装、升级、退出，生产及在跑 PR 不受影响；[worker] 可信身份、唯一 ID、重跑、生产保护、云兜底与阻断矩阵全部通过 |
