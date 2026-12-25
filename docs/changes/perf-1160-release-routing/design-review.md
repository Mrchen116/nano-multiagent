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
