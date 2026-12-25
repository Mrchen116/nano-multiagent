# perf-1160 设计审查

## Round 1

### Metadata

- reviewer 为 Codex /root/releasegate，独立于设计作者。target 为 prep/perf-1160-release-routing@3316e8701f585485822e04e75276f5d30614401f 的 motivation.md、baseline.md、design.md 与 M1-cloud、M2-mini 两个目录骨架。
- review_mode 为 full。mode_reason 为首次 Gate 2，跨工作流、实际安装包和 Mini 信任边界，合并 product-journey-review 设计检查。
- started_at 2026-12-25T11:11:32+09:00，completed_at 2026-12-25T11:19:30+09:00，duration 0:07:58（含中断）。

### Verdict

Issues Found，1 CRITICAL / 0 WARNING。整体旅程设计判定 Blocked (Inconclusive)。M1 设计 pass，M2 传输和演练前置 inconclusive。未观察到实物运行失败。整份设计尚未 Approved。可把 M2 明确移出本次交付、保留后续设计待办后复审 M1，或先闭合下述问题再复审。

### Coverage 与证据

- 现状与目标。按 baseline.md 六行复算 A + max(B,C) + D，结果依次为 1536、1996、1391、1518、2269、11309 秒。三次单轮中位从 2668 秒至 1518 秒，未计新增传输、排队与当前 mac-15，不能据此判定 30 分钟达标。未重新拉取历史运行。失败与补跑须另保留全程记录。
- M1。实际入口 .github/workflows/node-release.yml 由 source 检查配置、镜像与指定源码，当前 publish 等待各平台后才构建测试。package.json 的 build 调 scripts/build-node-release.mjs:41-44 生成两个目标文件。scripts/publish-node-release.mjs:29-48、55-109、122-146 依赖指定 checkout、包内元数据、平台、镜像与工作流版发布策略，先创建 Release 再匿名下载验摘要，最后上传更新清单。设计保留原构建树 diff 检查、测试前后摘要、成功生产者 ID、输入与下载复核，读写权限分离，选择性重跑缺输出即阻断。只移走构建测试，复用发布器，未重复实现发布策略。发布前失败不得写入，匿名验证失败时已有资产可能公开，须阻止清单晋级，不能声称全程零写入。
- M1 的 pass 限设计。依据 design.md 的真实安装运行要求、Runbook 第 1 项和 M1 reviewer 退出标准，验收必须将下载复核后的同一 nano-node.tgz 用于隔离安装启动，核对版本及来源并保留记录。apps/node/tests/node-release.test.ts:28-33 自建测试包，单测成功和摘要一致本身均无法证明真实包可用。无须正式发版。
- M2。.github/workflows/desktop-candidate.yml:31,140 对非 PR 强制两平台运行，node-release.yml 的 sign-macos 依赖整个 desktop。拆分 Windows 调度和唯一 Mac 来源合理。mac-wire.sh 两组 ignored 用例、macOS 15 实包复验、受保护签名及最终票据验证各有独立职责。保留 PR 默认路径、生产保护、发行独占且不抢占、50 秒接单窗口、过期拒收及真实测试失败阻断，覆盖用户约束。scripts/mini_ios/controller.py:28-67,401 与 run.sh:43 只提供 PR 调度和测试路径。可复用资源准入，不能把测试回执当发行来源。主线程报告 #952 外盘 iOS 已完成。对比 c2642495f 发现 sync_inputs.py、worker.py、worker.sb 有变化，发行实现前应以最新隔离规则核对。该进展无法证明发行传输可用。
- 边界与里程碑。docs/specs/im/desktop-client.md:19,114 的公证、更新和拒绝条件不变，换用另一种满足同包要求的传输实现也不改变产品契约，no spec delta 成立。两阶段均改 node-release.yml，按依赖串行。有实物演练和故障恢复计划，无新增可见交互或模型输入，无需原型、录屏、Agent Context 或一次性数据迁移提示。两目录均仅含 .gitkeep，未把尚未实施的验收当成既有成果。

### 历史问题闭环

首次审查，无历史问题。

### Issues

- R1-C1（CRITICAL，M2，design.md:31-34,75）。第 5 项要求设计审查确认实际可用的传输后端和演练环境，目前只有临时存储的期望属性。缺少已获准使用的后端、云端与独立传输进程的身份及任务绑定方式、实际隔离演练入口。现有 PR 回执不能提供这些能力。mac-15 与候选并行，也需说明如何在等待期限内识别本次唯一胜出来源、重跑及迟到结果。否则协调作业无法证明给 15、签名和发布的是同一个获准候选。关闭开关能避免上线风险，无法令 M2 可实施。请给出可用方案与环境依据，或将 M2 从本轮交付拆出后保留禁用条件。无需为设计审查开通外部设施或提前执行正式发行。

### Recommendations

无额外建议。

### Author Resolutions

- R1-C1 accepted。拆出独立 perf-1162，保留完整待审草案与未满足条件。perf-1160 只交付云端并行，不开通外部设施、不启用发行分流。Mini 已有 PR 验收 51706125443，不代替发行账户与传输演练。

## Round 2

### Metadata

- reviewer 为 Codex /root/releasegate，target 为 prep/perf-1160-release-routing@0022182ac51d1b58688f4d4ac26ef0b9b68bbc96 的 perf-1160 全部设计、动机、基线和 M1-cloud 骨架。
- review_mode 为 full。mode_reason 为移出整个 Mini 里程碑，需复核交付范围、实际发行入口与验收职责。合并 product-journey-review 设计检查。
- started_at 2026-12-25T11:20:20+09:00，completed_at 2026-12-25T11:20:49+09:00，duration 0:00:29。

### Verdict

Approved，0 CRITICAL / 0 WARNING。perf-1160 的 M1 旅程设计 pass。此结论仅适用于设计，不代表已完成实物验收、达到性能目标或批准 perf-1162。

### Coverage 与证据

- 需求和基线。motivation.md 的目标状态首段与影响范围明确限定云端并行，Mini 目标随原始诉求保留给后续单。baseline.md 六次样本未变，三次无重试的估算中位为 1518 秒。30 分钟目标仍须同条件实测，失败、重试及排队另记。不得为验证主动发版。
- 实际入口。对比 4c922bb25 和本轮目标，node-release.yml、desktop-candidate.yml、build-node-release.mjs、publish-node-release.mjs、release-im-image.mjs 均无变化。复核 source 分出的 Windows、desktop、mac-15 和签名复验链，当前构建与全量测试仍串行处于 publish。设计仅迁出 Node 构建与测试，保留原工作区清洁度、固定版本和云端平台门禁，未授权改变 Mini、签名环境或正式发布行为。
- 架构与数据流。build-node-release.mjs:38-44 输出指定源码的包与清单，候选作业负责一次构建、验证与交接，发布作业独占写权限。生产者 ID、同次运行、两个摘要和指定 SHA 固定选择性重跑的输入，丢失则阻断。复用工作流版本发布器核对指定检出、包内元数据、平台与镜像，保持创建后匿名验证、验证后上传升级清单的顺序。Runbook 的失败无写入适用于发布前演练。
- 实物与验收。design.md 明确要求真实安装和运行证据。对 Runbook 第 1、2 项，应按此要求在隔离环境安装并运行传输复核后的真实 Node 包，记录源码与摘要，验证坏包拒绝。仅模拟传输边界，不可以离线验摘要或源码启动替代包运行。既有平台验证继续阻断发布。无 UI、模型上下文或数据迁移变化，无需录屏、原型或迁移提示。
- 契约及里程碑。docs/specs/im/desktop-client.md:19,114 的公证与更新行为不变，不新增协议约束，no spec delta 合理。M1-cloud 为唯一交付目录，worker 与 reviewer 分工覆盖同包、失败、重跑、时间和交付校验，无并行改写同一工作流的冲突。回退可单独恢复原串行流程。

### 历史问题闭环

R1-C1，Author Resolution 为 accepted，拆分 perf-1162。核对 perf-1160 的架构总览、里程碑及目录均已排除 Mini 交付。perf-1162/design.md 开头明确待审且关闭，依赖方向仅从 perf-1162 指向 perf-1160。对本单判定 closed。私有传输、身份和演练入口在后续单仍待确认，PR 外盘运行无法替代。

### Issues

无。

### Recommendations

无额外建议。
