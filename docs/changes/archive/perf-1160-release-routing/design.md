# perf-1160 正式发布 Node 并行设计

## Changelog

## 现状分析

基线 4c922bb25746109334aa60215e349639976704a6。[时间回放](baseline.md)表明常规发布与异常长尾需要分别处理。

- node-release.yml 的 source 校验发行输入、镜像和平台。publish 在所有构建后才安装依赖、构建一次 Node 包、执行全量测试、下载平台包、发布并匿名验证。
- desktop-candidate.yml 同时服务 PR 和正式发行。现有 package_mac 只在 PR 事件生效。直接传 false 仍会启动 Release 的云端 Mac 构建。sign-macos 又依赖整个 desktop，包括 Windows。
- scripts/mini_ios/controller.py 只接可信 PR。run.sh 的 desktop 分支只执行 mac-wire.sh；回执是测试结果，不能证明安装包来自某次构建。现有账号、缓存、发布权限均不能直接复用作发行信任根。
- scripts/publish-node-release.mjs 使用当前 Git HEAD 和工作流版本的校验逻辑，检查源码、镜像、平台、摘要和分发方式。默认包和公证包有不同的最终准入要求。

## 架构总览

先独立交付 M1。云端 source 成功后并发执行 Node、Windows、桌面候选和 macOS 15 合约。publish 等依赖全部收口后仅负责收集、复核和发布。Mac 分流移交 perf-1162，保持关闭。本单不修改 Mac 构建、签名、调度或凭据。

## 关键决策与数据流

### M1 在 GitHub 提前验证 Node

1. source 原有输入、版本并发组、平台判断、镜像校验全保留。新增只读 Ubuntu 作业 node-candidate，仅依赖 source，按 inputs.commit 检出，禁止保留凭据。保留 Node 24.22.1、pnpm 11.7.0、冻结安装、前端 npm ci、pnpm build、pnpm typecheck 和 pnpm test，顺序不变。保留在原工作区检查 git diff --quiet HEAD，避免拆开后只检查全新检出。构建后和测试后核对包及候选清单未经替换。
2. 仅成功时上传 dist/node-release 下的 nano-node.tgz 和 manifest.candidate.json。名称包含 run_id、生产任务的 run_attempt 和源码 SHA。输出不可变 artifact ID、包及清单 SHA-256。按 ID 下载并验证同次运行和输入，拒绝多余路径、缺件和篡改。选择性重跑可沿用本次运行成功上游的原 ID；若输出丢失则阻断并提示补跑上游，不靠文件名前缀取最新。
3. publish 的 needs 和 always 条件显式要求 node-candidate 成功，原有 Windows、desktop、mac-15 和 verify-macos 的必需与允许跳过条件逐项保留。仅发布任务取得 contents:write。仍从工作流版本保存 publish-node-release.mjs 和 release-im-image.mjs，再切换到指定源码，设置相同 Node 版本，不重复构建。照旧下载各平台包、复核、创建版本、匿名下载校验并保存 IM 部署清单，禁止自动部署。失败时不覆盖已有 tag。
4. 分别测上传、重新检出、下载和复核开销。三次同条件的无重试对照中位数目标 30 分钟内，所有失败及排队另报。M1 不更改 Mac 路由，不依赖任何 Mini 权限。

## 五端对齐矩阵

| 平台 | 处置方式 | 理由与验证投影 |
|---|---|---|
| Web | platform-exempt | 不改 Web 行为，保留前端安装、构建和通信测试。 |
| Desktop (macOS) | platform-exempt | 保留原构建地点与步骤，验证实际 DMG、升级清单、公证和 macOS 15 兼容性。 |
| Desktop (Windows) | platform-exempt | 原构建、覆盖安装和卸载测试继续阻断发布。 |
| iOS | platform-exempt | 本工作流不发行 iOS，不改变 PR 分流范围。 |
| Node (macOS / Windows / Linux) | platform-exempt | 不改变安装及更新协议，复核测试后发布的同一份包。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力与阶段 | 证据方法 |
|---|---|---|---|
| 发行链 | 是否并行且只发布通过验证的同一包，旧版本与重跑行为是否一致 | change-design-reviewer、change-code-review | 工作流依赖、条件真值表、候选清单、摘要、拒绝用例、历史回放 |
| 实物与隔离 | 能否用真实 Node 包复验同包交付和损坏拒绝 | product-journey-review 与独立代码审查 | 同 SHA 真实包、发布器离线验包、无写权限的失败用例 |

无产品 UI 变化，不录制界面视频。真实安装和运行证据仍必需。

## 契约层增量

no spec delta。保持 docs/specs/im/desktop-client.md 的安装、更新、默认未经公证说明及公证失败阻断约定；不修改模型输入、发行接口和清单格式。长期运维说明随实现更新。

## 风险与回退

M1 出现工件不一致即停止发布，按原流程重新构建，不能重签或覆盖已有版本。无历史数据迁移，不在本阶段创建账户、存储、凭据或修改线上路由。

## Runbook for Reviewer

1. 以基线和同一指定 SHA 运行隔离的非发布演练，不赋予创建 Release 权限。记录 source、Node、各平台和发布前校验的时间戳。核对并行、仅一次构建、测试前后与下载后的摘要。覆盖旧源码、选择性重跑、测试失败、缺件、错 SHA、错镜像、误用内测包及公证失败。确认任一失败均无发布写操作。
2. 以隔离检出和真实 Node 构建产物模拟上传和下载边界，验证包内容与摘要一致，在无发布令牌的环境中测试失败矩阵。平台安装、公证等原有流程保留，在正式发行中继续执行。没有真实运行时只报告历史推算和本地测量，绝不以演练代替正式发行。
3. 历史对照见 baseline.md。初始基线在本地运行 tests/unit/test_macos_distribution.py 与 tests/contract/test_ci_feedback.py 共 33 项，Node 24.22.1 运行 tests/integration/release-im-image.test.mjs 和 desktop-release.test.mjs 共 7 项，均通过。仅为改动前基线。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-cloud | 提前验证 Node | 独立设计审查通过 | 云端 | node-release.yml、发行契约测试、运维说明 | [reviewer] 保留既有安装与发布校验，验证失败无发布；[worker] 同包摘要闭合、并发时间记录、选择性重跑及失败矩阵通过 |
