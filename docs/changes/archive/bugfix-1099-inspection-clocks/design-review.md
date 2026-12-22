# 配置检查时钟设计审查

## Round 1

### Metadata

- reviewer: Codex 独立审查线程 design1099
- target: unit/bugfix-1099-inspection-clocks @ 2b0fe97f3173abccfbfbc9fd263959c453948579，incident.md v1 与 design.md
- review_mode: full
- mode_reason: 首次 Gate 2，复核原始故障、计时语义、范围及整体验收计划
- started_at: 2026-12-23T01:19:57+09:00
- completed_at: 2026-12-23T01:21:02+09:00
- duration: 65s

### Verdict

Approved

0 CRITICAL / 0 WARNING

### Coverage 与证据

- **原始故障**。运行 51091637783 的 job 157762927021 第 817–831、3080–3118 行中，挂起用例 2623 ms 在 startup 触发 startup_stalled。慢初始化 2657 ms 收到 catalog_timeout，早于完整 3200 ms 帧延迟，原日志没有其阶段。incident 已保留这一区分。第 3121–3137 行 prewarm 是路径长短名差异。Node 的 resident-catalog-and-swr 第 162–169 行用虚拟计时与模拟 inspector，无法证明同因。
- **恢复边界**。#880 job 157754791580 失败于 configuration-inspector-recovery.test.ts:158 的显式 initialize，先于第 162 行 inspect，单独走租约恢复。#885 job 157785049645 第 1070 行同文件四项通过，失败项为 usage-http，另一个 job 157785049754 失败于 relay-recovery。不能据此次资料变更进程身份判断或清理保护。
- **真实链路与职责**。apps/node/src/main.ts:305 构造检查器，capability-requests.ts 在常驻查询不可用时调用 inspect。packages/dsh-integration/src/client.ts:132–166 给检查子进程加载生产进度模块并启动真实 DSH。inspection-startup-progress.ts 在完成真实文件加载后按 5000 ms 节流，index.ts:689–696 的 health 结束采样。configuration-inspector.ts:653–735 从 run 起算总额度，在 launch 恢复和建目录前启动静默计时，health 后切换阶段并沿用原截止时间。2500 ms 无法覆盖首轮常规报告。复用测试里的帧阻塞和公开预算即可构造对照，无需向产品增加回调或更改跨包依赖。
- **判别能力**。configuration-rpc.ts:109–121 的 POSIX 7 秒和 20 秒用于测试输入。8 秒初始化跨过静默期，恢复错误的静默计时应使成功路径失败。挂起场景同时检查阶段、原因、初始化耗时和从启动起算的硬上限，能识别错误重置预算。保留 400 ms 静默、慢加载进度与硬上限、调用者截止、扩展限制及 Windows 默认值验证。原 25 秒单项上限不变。Windows 负载下能否完成仍需实施后实测。
- **取消和回收**。configuration-inspector.ts:372–395、732–737、777–801 显示调用者取消可早于工作者释放，成功也异步清理。设计要求进入初始化后取消并等待释放、检查临时目录，覆盖两者时间差。真实进程和受控帧延迟能够验证该路径。
- **契约与审查安排**。docs/specs/gateway/agent-capabilities.md:1284–1318 覆盖按需隔离、取消、租约、进度与扩展限制。即使用其他方式只延迟真实 initialize 帧，同样满足现有条款。no spec delta 合理。五端矩阵把实测责任放在 Node，未改变客户端、模型输入、工具语义、安装包或部署数据，无专项旅程、原型、录屏或迁移需求。
- **M1**。单文件范围避开 #887，独立代码审查应对照本机与 windows-2025 的全文件日志、反例失败点及最终测试内容。限本分支的临时工作流需移除，保留原 CI、产品时限和全部既有断言。设计裁决不替代实施验收。

### 历史问题闭环

首轮，无历史问题。

### Issues

无。

### Recommendations

- R1-R1：取消时可在 loaded 事件后异步触发，核对 operation_failed 的 initialize 阶段、catalog_cancelled 与最终释放。同步在 loaded 回调内取消时，产品尚未派发 initialize。检查目录前应区分真实释放和 afterEach 删除测试根目录。
