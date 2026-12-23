# 设计审查

## Round 1

- reviewer target: /root/design，850b0ca7d（基线 48df81c24）
- review_mode: full
- mode_reason: 首轮独立审查
- started_at: 2026-12-23T17:38:49+09:00
- completed_at: 2026-12-23T17:39:23+09:00
- duration: 34s
### Verdict

Issues Found，1 CRITICAL / 0 WARNING

### Coverage

核对 motivation、design 和 M1。agent-lifecycle-host.ts:223、relay-session.ts:172 分别进入 startAgent、start。runtime-partitions.ts:247–299 的单飞与 runtime-hosts.ts:277 的初始化回调适合承担依赖，client.ts:301–389 已有启动清理，无需改 DSH、崩溃预算或 SLA。提前加载限制于有需求的个人分区，门后沿用生命周期、快照同步与停用检查，快照请求后的失败保留 resumeModelDependents。gateway/service-lifecycle.md:317–331 与 personal-agent 的现有语义不变，no spec delta 合理。无迁移、UI、模型输入或交付载体变化，无需原型或录屏。单组文件范围清晰，节点回归与双进程证据适用，整机由委派方另验。恢复验证缺口见下。

### Issues

- R1-C1 CRITICAL · design.md 方案第二段及 M1。已绑定 DSH PA 配置落盘后、回执完成前退出，重开时 ordinary.onReady 等 operations.recover（runtime-hosts.ts:396–402）。即使配置已一致，pending 回执仍执行 prepare（packages/personal-assistant/src/configuration.ts:165–196），经 agent-configuration-service.ts:329 和 runtime-partitions.ts:486–491 等待同一 PA 的 starting。该 PA 又等待 ordinary 完整 onReady，形成死锁。initialRole 保护仅覆盖 ordinary，快照依赖集合不参与此环。需明确如何拆环并覆盖 pending PA 回放能完成、快照顺序及单次启动，例如有待恢复配置时沿用原启动路径。

### 历史问题与建议

首轮，无历史问题。无额外建议。

### Author Resolutions
R1-C1 accepted。设计补充配置恢复约束、回放测试和并发队列保护。

## Round 2

- reviewer target: /root/design，610388282
- review_mode: delta
- mode_reason: 仅增加配置回放约束与并发请求处理，复核 R1-C1 和受影响的 M1 验证
- retained_from: Round 1，启动入口、职责、快照同步、用户约束及验收载体未变
- started_at: 2026-12-23T17:40:04+09:00
- completed_at: 2026-12-23T17:40:09+09:00
- duration: 5s
### Verdict

Approved，0 CRITICAL / 0 WARNING

### Coverage 与历史问题闭环

R1-C1 · Author Resolution accepted · closed。configuration.ts:92,112–118 的 busy 同时包含持久 pending 和已入队操作，两个入口跳过预加载后，ordinary.onReady 可按基线按需启动 PA，不再等待依赖自身的任务。新增操作仅在等待前置条件时快速退出，避免 prepare/apply 加入该任务。M1 已要求回放 prepare、快照与单次启动验证。

### Issues

无。

### Recommendations

R2-R1 · 并发请求测试核对上层结果。agent-configuration-service.ts:375–404 将普通 prepare 异常映射为 capability_usage_unavailable，避免误将该结果描述成自动重试。

## Round 3

- reviewer target: /root/design，03666337a
- review_mode: delta
- mode_reason: 复核混合节点前置依赖及新增五端对齐矩阵
- retained_from: Round 2，配置恢复保护及 R1-C1 关闭依据未变，其他未变部分沿用 Round 1
- started_at: 2026-12-23T17:46:25+09:00
- completed_at: 2026-12-23T17:46:29+09:00
- duration: 4s

### Verdict

Approved，0 CRITICAL / 0 WARNING

### Coverage 与历史问题闭环

基线 48df81c24 的 runtime-partitions.ts:247–277 只有 Relay 等 cli-main。修订后混合节点 Relay 维持该顺序，定向 PA 无论先到后到都只依赖 ordinary，CLI 失败由 Relay 报告。两种到达顺序均纳入验证，无 CLI 时仍重叠加载。五端矩阵符合 change-workflow.md:52–64，变化在共享 Node 生命周期，未改变桌面宿主、页面或客户端协议。Windows 整机联验仍由委派方负责。本轮限设计，代码和测试由实施审查核验。R1-C1 维持 closed。

### Issues

无。

### Recommendations

无。
