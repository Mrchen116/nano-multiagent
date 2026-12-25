# perf-1162 在 Mini 构建正式 Mac 候选

对齐 [motivation](motivation.md)，与 perf-1160 并行。仅实施 Mac 候选，Node 并行由 perf-1160 负责。

## Changelog

2026-12-25 (M2-offline)：用户要求按常规 CI 做法。取消两账户、私网服务、证书及额外调度方案，正式作业保留 GitHub，本轮只交付可以独立验证且有实际用途的 M2-offline。

## 现状分析

### 涉及范围

63c005daa 上 node-release.yml 的 source 校验明确版本、源码与镜像，desktop-candidate.yml 为 PR 和发行共用，两个 package 开关仅对 PR 生效。正式发行有两个 macos-15 作业，分别打包与运行 mac-wire.sh。sign-macos 等 desktop 成功后按固定名称下载，verify-macos 校验最终签名包，publish 汇总各平台并匿名验证。固定名称不足以区分重跑。

### 既有约束

[桌面客户端](../../specs/im/desktop-client.md) 要求 macOS 15 arm64 实际可安装，默认未经公证，选择公证必须完成保护环境签名、公证、装订和 Gatekeeper 验证。唯一生产 IM 与 Gateway 共用 Mini，不能在此注册公开仓库 runner，也不能复用生产 Tunnel 或开放公网收包端口。

### 可复用能力

只读现场为 Mini 26.5.2、Tailscale Running、NanoCI APFS 外盘约 455 GiB 可用、IM health 200。已有 nanoci、nanodesktop、nanoarchive 和 PR 控制器，未见独立发行账户或目录。主仓公开，变量名清单仅统计配置与 MINI_IOS_ENABLED，无发行凭据。未发现获准复用的私有对象存储或私有工作流。PR 的 Guard.begin/end、worker 租约、UUID 及沙箱可扩展；Guard.check 在单任务时跳过部分持续监测，发行须单独强制。PR 的成功信号无法传包。

### 相关历史

perf-1160 [R1-C1](../archive/perf-1160-release-routing/design-review.md) 要求传输、身份绑定、隔离演练及唯一晋级。外盘 PR 51706125443 只证明当时 PR 成功。perf-1157 和 bugfix-1159 的 PR 账户、缓存和回执不作为发行信任根。[六次发行](../archive/perf-1160-release-routing/baseline.md) 中的长尾包含 Mac 空排队和独立发布失败，保留两类分母。

## 架构总览

在原 desktop-candidate.yml 的 macos-arm64 作业中调用共用脚本，保留原 macos-15 环境、PR 开关、Windows 并行、独立 mac-15 合约、受保护签名、公证后验证及发布。GitHub 原生不可变 artifact ID 从 producer 传到最终消费者。Mini 可使用同一脚本在外盘临时目录演练，演练包无晋级入口。

## 关键决策

1. 本轮不改变线上调度。现有 CI 账户、APFS、Node 和 pnpm、Rust 工具、生产准入可复用。现有 PR 控制器没有安装包上传能力。普通同用户隔离目录用于干净构建，不声称提供跨身份安全隔离。直接给公开仓库注册常驻或单次 runner 不在授权内。GitHub [单任务 runner](https://docs.github.com/en/actions/reference/runners/self-hosted-runners) 支持原生上传，但还需保证接的是指定任务并处理无资源排队，[官方安全说明](https://docs.github.com/en/actions/reference/security/secure-use) 提醒公开仓库的风险。本轮不注册。
2. 本地演练作为受控离线入口，不挂载常驻服务、不派 PR、不自行写生产配置。Mini 运行需通过已有运维准入并独占空闲时段，未获准时只在隔离开发环境执行。正式分流后续需补独立设计审查，覆盖调度优先、生产保护、可验证传输与 15 同包实测。本阶段不增无人使用的开关或空作业。
3. 继续按 GitHub 固定 ID 取件，显式阻断空 ID，拒绝同名误取。保留全部已有 DMG 内容、最低系统版本、签名和发布器校验。发行工具取工作流版本，不要求老源码包含新脚本。

## 接口与数据流

- packaging/desktop/macos/mac-candidate.sh 放入已有 package_mac 路径并补单文件选路测试。PR 使用本次合并 SHA，老发行使用工作流 SHA 的脚本。按 build、package、verify、lifecycle 执行原有全部命令。保留 pnpm 冻结安装、前端、平台一致性、Cargo 测试和构建、统计配置、实际 DMG 拷贝启动、种子、独立 IM、Node 24.22.1 与 CLI 及退出检查。工具链按现有 Node 24.22.1、pnpm 11.7.0、Python 3.12、Rust stable 约束，记录实际 rustc。原 PR 与直发工作流仍按原开关运行，不改渠道。
- scripts/mini_ios/rehearse-release.sh 接受完整 SHA、显式版本、固定镜像和已授权的空闲演练目录。仅从当前本地 Git 对象库以 no-local、no-checkout 方式复制已审定提交，要求检出 HEAD 匹配，目录每次 mktemp 新建。隔离 HOME、TMPDIR、pnpm、npm、Cargo、pip、XDG，使用预装工具，默认不启用统计。按 tauri.conf.json 设置部署目标。只在成功后打印本地结果路径和摘要，失败回收临时目录并保留非零状态。无上传、签名、账号修改或自动安装到生产。启动演练前的授权和操作系统资源准入由调用者保证，不绕过现有 PR 控制器自动投产。
- macos-arm64 上传名称保留 PR 原样；正式发行加 run 和生产 attempt，并从 workflow_call 透出 upload-artifact 的 ID。sign-macos 仅接收 desktop 的 ID，verify-macos 仅接收 sign-macos 的 ID。publish 只在对应验证成功时按模式显式选择 desktop 或 verify-macos 的 ID，不用空值回落。下载前校验正整数 ID，使用当前 run 的 actions/download-artifact 并合并单工件目录。按原成功上游 ID 可单独补跑，不以消费 attempt 重新推算来源。失败、缺失和过期阻断。发布前保留原发布器对来源、架构、镜像、分发模式、大小和摘要的检查。无桌面场景不执行 Mac 下载，Windows 和 Node 不变。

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
| 发行链 | 唯一 ID、关闭分流与阻断是否闭合 | change-design-reviewer、change-code-review | 工作流真值表、选择性重跑、脚本调用记录 |
| 实物 | 共用脚本产物能否在 15 实际运行且生产不中断 | product-journey-review、change-code-review | 同 SHA 实物、原始 job 链接、安装及清理记录 |

无 UI 变化，不录制界面视频。不得以受控测试替代真实 DMG。

## 契约层增量

no spec delta。桌面安装、升级协议、统计配置、公证要求和消费者保证不变。无模型信息变化。新建可选 CI 环境无需迁移历史数据或替换生产配置。

## 风险与回退

演练不能代替正式交付。若共用脚本或取件异常，停止本次候选晋级，复核后重新跑对应作业，不覆盖 tag。默认云路径本轮没有消除 macOS 排队。

## Runbook for Reviewer

1. 临时 Git fixture 在脏检出、错误 SHA、工具不符、构建失败和成功路径验证工作区、缓存和清理。检查共用脚本逐项执行、失败传播、嵌入 Python 语法以及两个 GitHub 工作流 actionlint。对官方包选取测试缺 ID、错误 ID、老 attempt、公证与非公证、无桌面及 Windows 保留。
2. 隔离环境以同一 SHA 跑真实打包，在 GitHub macOS 15 观察 PR 实物运行，核对 DMG、种子、独立 IM、退出、升级及清理。保留原始日志和 job 链接。受保护签名或发版须另有授权。实物未完成时保留 active 状态，不用桩替代。
3. 后续 M2-mini 单独确认接单、云兜底、生产保护、跨机同一 ID 和 15 复验，跟踪前三次墙钟与所有失败分母，未完成不启用。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M2-offline | 共用构建和同包交接 | 修订 Gate 2 | 独立于 perf-1160 | 共用脚本、离线演练、GitHub ID、契约与运维 | [reviewer] 原云端实物与 PR 保障不变；[worker] 干净检出、独立缓存、失败清理、固定 ID、签名路径、actionlint 和相关测试通过 |
| M2-mini | 后续正式分流 | 另行设计、授权与实物演练 | 后续 | 现有 CI 调度、受信上传、同包复验 | [reviewer] 同 SHA 实物在 15 安装、升级及退出，生产与现有 PR 不受影响；[worker] 唯一 ID、生产准入、失败阻断与云兜底全部通过 |
