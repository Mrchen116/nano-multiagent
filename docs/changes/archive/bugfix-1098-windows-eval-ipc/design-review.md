# Windows 离线评测通道设计审查

## Round 1

- reviewer: Codex /root/ipc_design（独立 Gate 2）
- target: 70f2ec25c01c17f352a04cb8057304279817129e，incident.md、design.md、M1-eval-ipc 骨架
- review_mode: full
- mode_reason: 首轮，覆盖三条调用链与共享评测宿主
- started_at: 2026-12-23T01:16:01+09:00
- completed_at: 2026-12-23T01:17:51+09:00
- duration: 110s
- Verdict: Issues Found（0 CRITICAL / 1 WARNING）

### Coverage 与证据

- 原始证据来自 /tmp/w1090-evidence/51091637783 下的 job 文本。157762927455:1229–1244 的两项 EPIPE 与另一项 45s 超时分开，157762927167:1000、1121、1134 三项，157762927069:1026–1098 七项，157762927021:910 一项，157762927076:4542–4659 六项，共 19 项。控制端有 927069:1425 和 927076:4580 的 listen EACCES，Python 两项都在 Popen 报 WinError 2。保留断流待逐例复测的结论。已比较 ba55d3c04 到受审版本的主要传输与 Python 文件。
- 控制端和认证应归 integration 的 evaluation/control.ts。三个 runtime 插件分别调用监听，Memory 的 evaluation.ts:191–224 先建立可取消的运行实例，HALO 和 DolphinBench 共用连接。保留多 peer 回滚、取消与时限，沿用 RpcPeer 和 DSH 公开装配，避免跨包依赖。PA rig 经 evals/pa-eval-rig.ts:715、895–897 实际进入 HALO。凭据载体见 R1-W1。
- apps/node/src/main.ts:2008、2429、2486 持有逻辑时钟启停，Node 复用 platform-io.ts 的私有目录能力合理。三个 verify 脚本经路径存在性检查后使用 scripts/proactivity_evidence.py 的 ClockClient。保留公开模式拒绝、未配置禁用、POSIX 0600、单调与 settle，Windows 需实测拒绝和同路径回收。
- evals/eval_common.py:84 起被 HALO、Prospective、TriggerBench 使用，DolphinBench 的 ServiceBridge 另持数字 ID 和 method/params。只共享启动、读写与进程清理，保留各自协议与关联行为可行。evaluation-worker-wire.test.ts 经真实 Python 调用服务，另需按 M1 证明无响应时能在限时内回收本次进程树。
- docs/specs/gateway/heartbeat-cron.md:159 约束时钟能力与业务语义，未规定本机传输。no spec delta 合理，无迁移。五端中仅 Node 的隔离测试与离线评测受影响，无界面、模型决策、工具语义或用户交付链变更，无原型与录屏需求。独立代码审查加真实定向 runner 和本机往返适用。单 M1 覆盖共享接口，无并行冲突。维持现有 CI、断言和计时，交付移除临时工作流，按 change-workflow.md 的离线评测底座同步要求核对宿主文档与契约。此轮仅审查方案，未执行测试或触发 CI。

### 历史问题闭环

首轮，无历史问题。

### Issues

- **R1-W1** — design.md:15、21、37 将控制配置限定在隔离 profile 与控制者之间，但 profile 实际会被导出。packages/dsh-integration/src/client.ts:61–71 的 prepareProfile 将插件配置写入 profiles/nano/cordis.patch.yml。evaluation/halo.ts:272–285 通过这一配置传递端点。evals/halo/service.ts:549–564、evals/triggerbench/service.ts:191–201 经 evals/pa-eval-rig.ts:326–332 递归复制 dsh-home，过滤未排除该文件。若把随机凭据直接随地址写入插件配置，白盒诊断包将留存凭据，即使正常导出前已关闭监听，仍违反本单的诊断隔离承诺。请明确凭据如何仅供当次进程使用，避免原值随可导出配置留存，并将真实导出目录纳入无泄漏反例。无需修改评分或移除归档证据。

### Recommendations

- **R1-R1** — packaging/windows-host/GatewayHost.cs:60–76 对已存在目录默认直接返回。时钟的所有权反例可用预存目录加哨兵文件，验证启动被拒、关闭后哨兵仍在，避免仅凭 helper 成功推断目录归属。

### Author Resolutions

- R1-W1 accepted。真实导出会递归复制 profile。design 的关键决策与审查安排明确仅用单次子进程环境传递接入凭据，消费后删除，检查实际导出。
- R1-R1 accepted。时钟 ACL helper 不能证明预存目录归属。设计要求随机暂存、独占发布与预存哨兵反例。

## Round 2

- reviewer: Codex /root/ipc_design（独立 Gate 2 复审）
- target: 7acc5da2887246d76337815a75728119d66bc505
- review_mode: delta
- mode_reason: 本次补充了 Windows 凭据传递和目录发布方案，需复核实际子进程与导出、ACL 接口。范围未扩到业务协议、模型行为或其他里程碑。
- started_at: 2026-12-23T01:18:51+09:00
- completed_at: 2026-12-23T01:19:14+09:00
- duration: 23s
- Verdict: Approved（0 CRITICAL / 0 WARNING）

### Coverage 与证据

- retained_from: Round 1。对比 70f2ec25c..7acc5da28 只有 design.md 的关键决策、审查安排与审查记录变化。原始 19 项分母、三个入口、架构归属、五端与 no spec delta、M1 范围、真实定向验证和禁止改动常驻 CI 的判断沿用 R1。此次只审设计，运行效果待实施验证。
- R1-W1 — Author Resolution accepted，**closed**。design.md:15、37 将凭据与地址分开，子进程消费后删除，缺失拒绝。client.ts:61–71 只会把 profile patch 持久化，:136–167 另有按实例合并并传给 spawn 的环境。evals/pa-eval-rig.ts:326–332 仍可递归保留 profile，修订后无需裁剪白盒证据。实测须检查真实导出、profile 和原始日志均不含本次凭据。
- R1-R1 — Author Resolution accepted，**closed**。design.md:16、37 明确随机私有暂存与独占发布，预存路径拒绝，回收只针对本次发布。GatewayHost.cs:60–76 负责给新目录配置 ACL，无需修复共享父目录。预存哨兵反例可验证已有目录保持原样。

### Issues

无未关闭问题。

### Recommendations

- **R2-R1** — 实施单次子进程环境时留意 client.ts:132 将 options.env 引用交给 ConfigurationInspector，configuration-inspector.ts:461 会在后续启动检查进程时复用。可用独立环境副本，在 RuntimeClient 构造完成后即从副本删除临时凭据，同时保留监听插件消费即删除的要求。

### Author Resolutions

- R2-R1 accepted。使用独立环境副本，子进程创建后立即清除副本中的一次性凭据，避免后续检查复用。
