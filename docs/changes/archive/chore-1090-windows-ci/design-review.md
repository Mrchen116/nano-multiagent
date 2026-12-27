# Windows 持续回归设计审查

## Round 1

### Metadata

- reviewer: Codex /root/design（独立审查）
- target: 2a5201d6706620d2805ceb9e84f09c4ac1f0c1c8，spec.md、design.md
- review_mode: full
- mode_reason: 首轮，覆盖 Step 1B、CI 入口和实际桌面旅程
- started_at: 2026-12-22T23:50:00+09:00
- completed_at: 2026-12-22T23:51:30+09:00
- duration: 0:01:30

### Verdict

Issues Found，0 CRITICAL / 2 WARNING。两处判据需要补齐后复审。

### Coverage

- 现状与选路。核对 .github/workflows/ci.yml 的 changes 归档前置、backend-tests 六片与桌面子集，scripts/ci_change_scope.py 的非 PR 全跑及未知输入回退。gh run list 实查 develop 在 12 月 18–21 日连续四天约 19:17 UTC 派发 ci.yml（50369628185、50528717972、50668474629、50878625645）。复用该 dispatch 可避免仅 develop 上新设 schedule 无人触发。专属分支独立取证符合 active unit 在 PR 归档门禁前不能跑下游的事实。
- 架构与用户约束。独立测试驱动和 reusable workflow 是 CI 职责，沿用桌面现有进程控制、打包、客户端 API，无新增产品依赖。原 Ubuntu、桌面和其他检查保留，不动代理、Mini 或运行中的任务。临时根、宿主进程归属、受控模型与脱敏产物符合隔离要求。
- product-journey-review 设计核对。apps/desktop/src/config.rs、local_node.rs:1379、packaging/desktop/windows/smoke.ps1:61–118 和 CrewdenDesktop.iss:150–196 支持分别验证源码及真实原址覆盖。LAN 正反例、Solo 双就绪、PA 消息、强杀前后回合和旧身份/消息保留具备决定性观察。冷检查和夜间故障见下。真实 Windows 运行及安装包证据留 M1 实施后复核，本轮未验运行行为。
- 契约与退出标准。无产品行为、模型输入、界面或部署迁移变更，no spec delta、五端豁免及无录屏适用。单一 M1 无并行职责冲突，终版须留原始 job、诊断及选路对照，必验项缺失保留 active。

### 历史问题闭环

首轮，无历史问题。

### Issues

- **R1-W1** — design.md:30 仅约定首次请求和实时能力返回，无法证明触发冷 Inspector。apps/im-server/src/gateway.ts:843–852 注册后即预取，catalog-reads.ts:158–159 可命中缓存，apps/node/src/capability-requests.ts:134–174 可复用常驻结果。即使冷启动路径失效，HTTP 成功与没有 startup_stalled 仍可同时成立。请把保存后这次 catalog 对应的冷启动和成功完成列为必验，例如匹配同一 refresh_id 的 inspection.start（prewarmed=false、resident=false）和成功 inspection.done，见 packages/dsh-integration/src/configuration-inspector.ts:483、611、675。夜间 40 秒也须实际延迟被测启动阶段并验证其结束，避免只等待后读取成功。
- **R1-W2** — design.md:31–32 未指明永久 403/畸形记录打到哪条链路，任意拒绝后普通聊天成功仍可漏掉 Work 永久阻塞。packages/personal-assistant/src/work-sync.ts:175–199、241–306 对 scope_not_allowed 有合法宽限重试和单条隔离。请明确让异常记录进入实际 Work 同步路径并核对故障证据、有限处置及后续健康事件抵达 IM。明确注入场景内合法重试与相同记录无界重试的判别，保留其他场景的异常扫描。

### Recommendations

无额外建议。

### Author Resolutions

- R1-W1 accepted。预取和常驻会让单看 HTTP 产生假绿。M1 故障与观测细则增加冷启动日志配对与 IM 延时计时。
- R1-W2 accepted。按 work-sync.ts 的有界重试和单条隔离，新增注入与后续真实事件确认判据。

## Round 2

### Metadata

- reviewer: Codex /root/design（独立复审）
- target: 369db1b40d5dc38d06c3871ff0d08b395a7a56df
- review_mode: closure
- mode_reason: 与 Round 1 对比，仅在 design.md 追加 M1 故障与观测细则，并记录两项 Author Resolutions。需求、架构、里程碑和审查分工未变。
- retained_from: Round 1
- started_at: 2026-12-22T23:52:22+09:00
- completed_at: 2026-12-22T23:52:50+09:00
- duration: 0:00:28

### Verdict

Approved，0 CRITICAL / 0 WARNING。

### Coverage 与历史问题闭环

- **R1-W1 closed**。Author Resolution 接受冷启动日志配对与 IM 延时计时。design.md:77 以写入模型前的日志位置限制观察窗口，要求非预热、非常驻的同一 refresh_id 冷检查成功，并核对新模型。configuration-inspector.ts:483、611、675、739 的日志和成功路径支持该判据，预取可提供冷检查证据，缓存返回本身不能通过。local_im.rs:1921–1941、2002–2007 的内嵌 IM 子进程启动与健康探测支持独立验证 40 秒阻塞和同实例恢复。
- **R1-W2 closed**。Author Resolution 接受按实际 WorkSync 观察。design.md:78 将异常定位到安装后节点的 events 请求，限定事件、窗口、重试次数，要求单条隔离和后继健康事件获 IM 确认。work-sync.ts:30–35、175–199、227–240、372–398 与 inbox.ts:1838–1881 可区分短退避、隔离、后续成功及持续阻塞。格式拒绝应命中可隔离的 invalid_event 或 invalid_scope。此处仅确认设计可验，M1 仍须取得原始 Windows 证据。

### Issues

无。

### Recommendations

无。

## Round 3

### Metadata

- reviewer: Codex /root/windows_design（独立接手，原 /root/design 所在会话已更换）
- target: 07561482ab21b3c42497210649254080df83a5ef，基线 origin/develop@a5a3a7d8e65e51cc1fca13397e588da4de965391
- review_mode: full
- mode_reason: 与 Round 2 的 369db1b40 对照，需求未变，M1 退出标准由执行并归因改为最新集成通过。重新核对现有调用链、审查分工、历次裁决与三次实跑，覆盖接手后的基线和并行策略变化。
- started_at: 2026-12-23T05:26:11+09:00
- completed_at: 2026-12-23T05:27:35+09:00
- duration: 0:01:24

### Verdict

Approved，0 CRITICAL / 0 WARNING。仅裁决设计。

### 第三轮设计审查时的实施状态

原实施审查的 Blocked (Inconclusive) 保持有效。

### Coverage 与证据

- 选路与职责。对照基线，ci.yml 的 changes 仍先验 PR 归档，新增 windows_smoke 输出由 scripts/ci_change_scope.py 在既有判定后追加，覆盖相关路径、移动和全量回退。源码作业依赖该输出，夜间只从 develop 的 workflow_dispatch 调用。沿用 R1 记录的每日派发来源，本轮没有实测未来派发。Windows 构建与分片参数归 reusable workflow，探针负责隔离与观测，无需改产品、调度者、代理、Mini 或原 PR 作业。
- 后端。ci.yml:224–268 仍在 Ubuntu 跑原六片，package.json 的 test 直接进入 vitest run，vitest.config.ts 定义全套目录及默认时限。设计仅对 windows-regression.yml 的 nightly backend 追加 --maxWorkers=1，片间并行，保留两种原生 helper、完整构建、六片、45 分钟、fail-fast 关闭和失败退出。冻结点工作流及 tests/contract/test_windows_regression.py 仍为旧命令等式，M1 须按 design.md:27 同步改为对照原命令加唯一参数，并核对入口和失败传播。
- [51132986561](https://github.com/Mrchen116/nano-multiagent/actions/runs/51132986561) 与 [51137476209](https://github.com/Mrchen116/nano-multiagent/actions/runs/51137476209) 的临时工作流只差分支与 worker 参数。12 份分片日志均核验输入 7923d9639 的树 4b8961112、镜像 windows-2025-vs2026 20261213.340.1。逐条核对 all-tests.tsv 所指日志及超时信息，两轮 3,018 项的分片、标题、重数和 17 项跳过一致，失败 32 → 16。原 21 项外层超时转通过 18 项，仍超时 3 项，新增超时 4 项。墙钟 14:51 → 23:56，单 worker 最慢作业 23:52。证据支持在新增夜间任务接受更长耗时，不能推断全部失败都由并行造成。
- [51150599867](https://github.com/Mrchen116/nano-multiagent/actions/runs/51150599867) 已换输入树 c93b758e8，2,999 通过、17 跳过、4 失败，片 4 和 5 判红。configuration-inspection-prewarm、model-connection-retry 两项及 evaluation-runtime 仍需逐项核对。先验最新基线源码及安装，后端等待协调，未合入组合只作归因。最终以本单同步最新 develop 后的完整工作流和正式调用条件为准，保留首轮 148 项失败及后续失败、跳过、未处理异常和版本对照。单一 M1 无并行所有权冲突，必验未通过继续 active，归档后再验正常 PR CI。
- product-journey-review 设计核对。apps/desktop/src/config.rs 提供隔离无头源码入口，packaging/desktop/windows/CrewdenDesktop.iss 的 DataRoot 与 PrepareToInstall 支持真实覆盖安装。设计覆盖 LAN 允许和拒绝、Solo 与节点就绪、PA 回复、强杀收口与旧记录。夜间要求校验稳定包 tag 和摘要，在带空格目录实际安装、写入数据、候选覆盖并核验版本、身份、历史及后续请求，再做进程故障、慢启动、同步异常、重连和换址。审查编组 A 要求核对真实 Windows 作业与脱敏诊断，受控模型只用于验证产品链路。原始作业或必要观察缺失不能通过。
- no spec delta。只加验证，未改变生命周期、助手、节点契约或模型可读信息，无需更新随包技能、迁移、界面原型或可见旅程录屏。保留五端豁免和变更外的既有检查。

### 历史问题闭环

- **R1-W1 closed**。复核 Author Resolution 与 design.md:81。configuration-inspector.ts:527、577、718 区分常驻和冷检查，可按同一 refresh_id 配对成功结果。40 秒延迟须确认实际受阻及同一 IM 实例恢复。
- **R1-W2 closed**。复核 Author Resolution 与 design.md:82。work-sync.ts:21–27、63、225–229、303–372 支持区分格式隔离、403 三次短退避与单条确认。仍须看到后续不同健康事件获 IM 确认，普通流程异常照常判红。Round 2 无新增问题。

### Issues

无。

### Recommendations

无。
