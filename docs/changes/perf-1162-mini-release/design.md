# perf-1162 Mini 分流设计草案

依赖 perf-1160，未通过设计审查。需先解决 perf-1160 R1-C1 的私有传输和演练环境问题，保持关闭。

## Changelog

## 现状分析

基线 4c922bb25746109334aa60215e349639976704a6。perf-1160 时间回放表明常规发布与异常长尾需要分别处理。

- node-release.yml 的 source 校验发行输入、镜像和平台。publish 在所有构建后才安装依赖、构建一次 Node 包、执行全量测试、下载平台包、发布并匿名验证。
- desktop-candidate.yml 同时服务 PR 和正式发行。现有 package_mac 只在 PR 事件生效。直接传 false 仍会启动 Release 的云端 Mac 构建。sign-macos 又依赖整个 desktop，包括 Windows。
- scripts/mini_ios/controller.py 只接可信 PR。run.sh 的 desktop 分支只执行 mac-wire.sh；回执是测试结果，不能证明安装包来自某次构建。现有账号、缓存、发布权限均不能直接复用作发行信任根。
- scripts/publish-node-release.mjs 使用当前 Git HEAD 和工作流版本的校验逻辑，检查源码、镜像、平台、摘要和分发方式。默认包和公证包有不同的最终准入要求。

## 架构总览

先独立交付 M1。云端 source 成功后并发执行 Node、Windows、桌面候选和 macOS 15 合约。publish 等依赖全部收口后仅负责收集、复核和发布。M2 只替换 Mac 候选的来源，保留 M1 的发布关口。M2 默认关闭，在 Mini 完整 CI 和发行演练完成前不得接正式包。

## 关键决策与数据流

### M1 在 GitHub 提前验证 Node

1. source 原有输入、版本并发组、平台判断、镜像校验全保留。新增只读 Ubuntu 作业 node-candidate，仅依赖 source，按 inputs.commit 检出，禁止保留凭据。保留 Node 24.22.1、pnpm 11.7.0、冻结安装、前端 npm ci、pnpm build、pnpm typecheck 和 pnpm test，顺序不变。保留在原工作区检查 git diff --quiet HEAD，避免拆开后只检查全新检出。构建后和测试后核对包及候选清单未经替换。
2. 仅成功时上传 dist/node-release 下的 nano-node.tgz 和 manifest.candidate.json。名称包含 run_id、生产任务的 run_attempt 和源码 SHA。输出不可变 artifact ID、包及清单 SHA-256。按 ID 下载并验证同次运行和输入，拒绝多余路径、缺件和篡改。选择性重跑可沿用本次运行成功上游的原 ID；若输出丢失则阻断并提示补跑上游，不靠文件名前缀取最新。
3. publish 的 needs 和 always 条件显式要求 node-candidate 成功，原有 Windows、desktop、mac-15 和 verify-macos 的必需与允许跳过条件逐项保留。仅发布任务取得 contents:write。仍从工作流版本保存 publish-node-release.mjs 和 release-im-image.mjs，再切换到指定源码，设置相同 Node 版本，不重复构建。照旧下载各平台包、复核、创建版本、匿名下载校验并保存 IM 部署清单，禁止自动部署。失败时不覆盖已有 tag。
4. 分别测上传、重新检出、下载和复核开销。三次同条件的无重试对照中位数目标 30 分钟内，所有失败及排队另报。M1 不更改 Mac 路由，不依赖任何 Mini 权限。

### M2 仅分流正式 Mac 候选

1. 独立 release 开关，默认 false。仅允许受信仓库、明确准入的工作流版本、授权发布人及重跑人、workflow_dispatch 和 source 已核验的完整 SHA。旧版本或未在受信发布历史中的源码留云。PR 匹配规则保持原样。不要以 run.head_sha 替代 inputs.commit。任务键包含仓库、run_id、attempt、工作流 SHA、源码 SHA、版本、镜像 digest、统计模式、Mac 分发方式和一次性随机值。
2. 由受信控制器接收仅含上述非敏感参数的任务。Mini 使用独立无管理权限发行账户、外盘专用目录及独立冷缓存，不信任 PR 写过的内容。调度复用生产健康、外盘 UUID、磁盘空间、内存压力、租约和退出清理。首期发行独占构建资源。已有 PR 不被终止；有发布等待时优先分配下一个空闲时段。自云端分流任务启动最多等 50 秒，无可用资源立即转云，过期释放优先权。不额外增加第三个并发。
3. 统一复用 Mac 候选步骤，包括产品部署目标、前端和 Tauri、平台一致性、Cargo 测试、种子包和统计配置校验、DMG 打包、安装启动、内置 Node 及退出清理。支持原统计配置且不在日志和任务单传递令牌；未安全配置时直接留云。Mini 不持有 GitHub 发布、Apple 签名或公证凭据。Mac 15 合约任务和两组 ignored 测试保持阻断。Mini 26 构建的包必须在 macOS 15 上复验实际 DMG、启动和运行时，复用现有 mac-15 作业的机器完成，避免增加一次排队；合约先跑，若尚未收到候选则限时等待。公证时继续由受保护的 sign-macos 处理，最终 verify-macos 在 15 验证票据及 Gatekeeper。
4. Windows 与 Mac 调度拆开，不能由 Mini 分流决定拖慢 Windows。保留 PR 原有 package_mac/package_win 语义。正式发行选定唯一 Mac 来源后只把已验过的候选传给后续签名和发布，公证分支不能降级为未经公证。原有 Windows 和所有 Mac 结果在发布前显式汇总，未选路线可跳过，选中路线必须成功。
5. 交接采用受控临时存储。云端只读协调作业申请按任务键隔离、限时且仅可写一次的上传地址，仅交给独立的受信传输进程。构建进程不接触地址。传输进程只接受规定文件，拒绝符号链接、越界、重名和异常大小，计算文件长度及 SHA-256，将任务键、清单及摘要通过受认证通道回传。云端按键收取并独立验摘要和发布器要求的内容，转成同次运行唯一的 GitHub artifact，再删除中转对象。禁用公开链接和 PR 可写缓存。未确认私有存储、身份绑定、成本与保留策略前不配置外部服务，路由保持关闭。M2 设计审查须确认实际可用的传输后端及演练环境。
6. 无接单、资源保护退出或明确基础设施故障可一次性切换到原云构建。收回租约、丢弃迟到结果且只允许一路晋级。已开始构建后原因不明的失联、测试失败、来源不符、签名或完整性失败必须阻断。保留原始失败记录。单独重跑时旧任务不得提交给新尝试。

## 五端对齐矩阵

| 平台 | 处置方式 | 理由与验证投影 |
|---|---|---|
| Web | platform-exempt | 不改 Web 行为，保留前端安装、构建和通信测试。 |
| Desktop (macOS) | platform-exempt | 仅调整构建地点与顺序，验证实际 DMG、升级清单、公证和 macOS 15 兼容性。 |
| Desktop (Windows) | platform-exempt | 原构建、覆盖安装和卸载测试继续阻断发布。 |
| iOS | platform-exempt | 本工作流不发行 iOS，不改变 PR 分流范围。 |
| Node (macOS / Windows / Linux) | platform-exempt | 不改变安装及更新协议，复核测试后发布的同一份包。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力与阶段 | 证据方法 |
|---|---|---|---|
| 发行链 | 是否并行且只发布通过验证的同一包，旧版本与重跑行为是否一致 | change-design-reviewer、change-code-review | 工作流依赖、条件真值表、候选清单、摘要、拒绝用例、历史回放 |
| 实物与隔离 | 能否在 15 启动 26 构建的包，能否防止跨任务污染和生产退化 | product-journey-review 与独立代码审查 | 同 SHA 原始产物、隔离安装启动记录、租约和资源记录、云端兜底演练 |

无产品 UI 变化，不录制界面视频。真实安装和运行证据仍必需。

## 契约层增量

no spec delta。保持 docs/specs/im/desktop-client.md 的安装、更新、默认未经公证说明及公证失败阻断约定；不修改模型输入、发行接口和清单格式。长期运维说明随实现更新。

## 风险与回退

M1 出现工件不一致即停止发布，按原流程重新构建，不能重签或覆盖已有版本。M2 先关云端入口、排空租约再停本机发行能力，PR 控制器和生产服务保持运行。无历史数据迁移，不在本阶段创建账户、存储、凭据或修改线上路由。

## Runbook for Reviewer

1. 以基线和同一指定 SHA 运行隔离的非发布演练，不赋予创建 Release 权限。记录 source、Node、各平台和发布前校验的时间戳。核对并行、仅一次构建、测试前后与下载后的摘要。覆盖旧源码、选择性重跑、测试失败、缺件、错 SHA、错镜像、误用内测包及公证失败。确认任一失败均无发布写操作。
2. Mini 现有外盘 CI 先取得完整通过记录。在独立发行账户验证挂载、实际构建子进程读写、工具版本和签名信任边界。对同一 SHA 分别在云端和 Mini 打包；比较版本、镜像、架构、最低系统要求、归档内容及安装行为，不能用两个构建的字节相等替代上述验证。
3. 在干净 macOS 15 环境打开所选 DMG，验证种子解压、Node 版本、CLI、独立 IM、退出和清理；签名模式复验最终票据。演练 PR 正在执行、外盘缺失、生产忙、租约过期、重复回执、坏包、重跑。逐项保存 job 链接、耗时和退出结果。未经授权不发正式版本，不接触生产数据。
4. 历史对照见 baseline.md。初始基线在本地运行 tests/unit/test_macos_distribution.py 与 tests/contract/test_ci_feedback.py 共 33 项，Node 24.22.1 运行 tests/integration/release-im-image.test.mjs 和 desktop-release.test.mjs 共 7 项，均通过。仅为改动前基线。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-cloud | 提前验证 Node | 独立设计审查通过 | 云端 | node-release.yml、发行契约测试、运维说明 | [reviewer] 版本与安装行为一致，验证失败无发布；[worker] 同包摘要闭合、并发时间记录、选择性重跑及失败矩阵通过 |
| M2-mini | 正式 Mac 包分流 | M1 稳定接口，启用前完成外盘验收、可信传输及隔离演练 | Mini | desktop-candidate.yml、node-release.yml、调度和隔离、发行演练与运维说明 | [reviewer] 实物通过 15 验证且不抢占 PR；[worker] 同 SHA 对照、生产保护、失联与篡改用例、关闭开关返回云端均通过 |
