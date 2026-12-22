# bugfix-1105 设计独立审查

## Round 1

### Metadata

- reviewer target: /root/recovery_design，独立 Gate 2，审查 `ba2a4ebfc` 的 incident.md 与 design.md，代码基线 `c8498c97b`
- review_mode: full
- mode_reason: 首轮核对全部需求、设计和 M1 验收边界
- started_at: 2026-12-23T02:19:07+09:00
- completed_at: 2026-12-23T02:20:36+09:00
- duration: 89s

### Verdict

Issues Found — 0 CRITICAL / 1 WARNING

### Coverage 与证据

- **现状与归因**。逐条对照 [六片日志](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112347408) 及两轮差异清单，计数见 R1-W1。[同机对照](https://github.com/Mrchen116/nano-multiagent/actions/runs/51115615257/job/157847269827) 的旧树 closed 通过，组合树报 `No turn/end for incomplete`。原测试第 45–60 行未检查准入，消费后以任意结束通知触发查询。现有证据不能区分未准入、通知遗漏与真实未结束。按输入核准准入、对应回合结束、持久终态和两次普通请求，可排除错认先前回合。[另组对照](https://github.com/Mrchen116/nano-multiagent/actions/runs/51116850215/job/157851728313) 的三条 inbox 和 affinity 两次均通过，支持保留原预算逐项诊断。
- **决策与架构**。`apps/node/src/main.ts:625` 创建 RuntimeSupervisor 并经公开 client 初始化。其 `client.ts:88–107,349–378` 处理 junction 归属和探针阶段，`src/index.ts:131,1636,1744` 提供自停日志、输入回执和持久观察。复用这些入口、现有插件与真实本机进程能覆盖三类场景，无需新运行时或改写生产行为。Windows 在途阻塞需实际跨过空闲窗口，保留两次 TIMEOUT、父子原步重试及取消后继续，不能只让服务端晚回。强杀要求故障标记、异常退出和重启认回同一输入；租约以冲突、释放和清除为证。检查真实 shell/PTY 子树、同宿主 B 持续运行和未认可路径拒绝，避免替身掩盖产品错误。
- **存储与恢复**。`storage-recovery.test.ts:15–30` 的 open 匹配硬编码正斜杠，原作业 157835756603 第 5421、5482 行显示模型和工具写入未按预期失败。设计要求独立验证实际命中，保留 Inbox、心跳和工具不重放断言。supervisor 的忙线程不得误杀，已接收的 stat 停滞才进入回收；Node 三种原任务状态和新输入均在验证范围。
- **约束、delta 与审查**。十二文件内测试调整，无用户界面、模型输入、安装包或运行时契约变化。沿用 gateway/agent-capabilities 的模型连接恢复场景及既有生命周期与交付规则，换用按输入查询或按回合关联事件均可验收。五端说明、无 delta、无迁移、不录屏符合范围。实施后独立代码与旅程审查核对 Windows 原始进程、文件、回环、重启与本地证据；禁止用单纯 RPC 成功代替副作用。无需改动 #882、既有 CI 或其他专项。
- **M1**。单组无并行冲突。限独立分支临时 Windows 验证，取证后移除工作流；保留反例、原始失败与同范围复验，产品失败继续标红。本轮只核已有证据和方案，未运行测试，未验实现。

### 历史问题闭环

首轮，无历史问题。

### Issues

- **R1-W1** `incident.md:18` 将指定失败写为 25 个（17 同名、8 新增）。按 `design.md:8` 的十二个精确路径筛选 `51112347408/*.txt` 中的 ` FAIL  ` 行，得到 **24** 个唯一用例，和 `common.tsv` 17 条及 `new.tsv` 7 条的并集对称差为空。新增为 inbox 三条，context-short-ids、closed、supervisor、task-thread-affinity 各一条。错误基数会使 M1 无法逐项对账。请更正历史数，并区分历史失败清单与十二文件复验总例数。

### Recommendations

无。

### Author Resolutions

- R1-W1 接受。精确核对十二个文件并更正为 17 + 7，已区分复验总例数。

## Round 2

### Metadata

- reviewer target: /root/recovery_design，独立 Gate 2，`8129658e5`
- review_mode: closure
- mode_reason: 自 `ba2a4ebfc` 仅修正历史统计和记录审查处理，设计、范围与 M1 未变
- retained_from: Round 1
- started_at: 2026-12-23T02:21:15+09:00
- completed_at: 2026-12-23T02:21:26+09:00
- duration: 11s

### Verdict

Approved — 0 CRITICAL / 0 WARNING

### Coverage 与证据、历史问题闭环

**R1-W1 — closed**。Author Resolution 接受并更正。复核 `incident.md:18` 已列明 24 个历史失败，定向复验统计十二文件全部用例。按十二个精确文件路径重新提取 `51112347408/*.txt` 的 FAIL 全名，共 24 条、24 个唯一用例，与 `common.tsv` 的 17 条及 `new.tsv` 的 7 条并集完全一致。复核仅涉及分母，未验实现。

### Issues

无。

### Recommendations

无。

## Round 3

### Metadata

- reviewer target: /root/recovery_design，独立 Gate 2，`b1bcc1963`
- review_mode: delta
- mode_reason: M1 仅重开 model、tool 两例的夹具生命周期与故障取证，未改共享接口、产品目标及其他场景
- retained_from: Round 2，沿用 Round 1 的架构、五端、无契约增量及 A 组安排。此轮只核重开增量
- started_at: 2026-12-23T05:14:16+09:00
- completed_at: 2026-12-23T05:14:50+09:00
- duration: 34s

### Verdict

Approved — 0 CRITICAL / 0 WARNING

### Coverage 与证据

- **证据边界**。[Windows 组合第 4 片](https://github.com/Mrchen116/nano-multiagent/actions/runs/51150599867/job/157969774136) 的去色日志 `4.txt:675–679,1219–1226` 确认 20,022 / 20,002 ms 整例超时，未定位到内部阶段。`report.md` 记录组合含 `d2e9e3234`，两次较快的历史结果不足以断定负载是唯一原因。目标测试从该版本至受审版本未变。
- **阶段边界**。`model-connection-retry.test.ts:455–509` 把首次启动、业务、再次启动与回收放在同一计时内。本地 Vitest 4.1.11 的 runner 在测试函数外分别调用有界 beforeEach、afterEach。独立准备可截止首代 ensureRoot。提交到末次单个 x 校验的 20 秒仍含第二次真实启动、模型连接关闭、关停中止原因及恢复提示和 write-once。写入等待、关停和恢复原有 5 秒限制均保留，业务慢仍会失败。
- **回收及验证**。`client.ts:205–212` 的 shutdown 等待子进程退出，旧测试的 server.close 未等待。新设计要求等客户端、连接及监听实际关闭再删目录。A 组应核查正常与受控超时路径均完整回收，分段记录可识别首次启动、写入、关停、重启、恢复及清理。以慢准备与慢关停正反例验证计时边界，保留原失败和新结果。无需改动全局 Vitest、运行时代码或 CI。此轮未运行测试，未判定实现及组合已通过。

### 历史问题闭环

R1-W1 维持 Round 2 的 closed。重开两例不改变此前十二文件历史基数。

### Issues

无。

### Recommendations

无。
