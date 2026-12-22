# 评测准备截止与回收设计审查

## Round 1

- reviewer: Codex /root/deadline_design，独立 Gate 2
- target: bd9c1e2c050e4da85ad2c5579662ba09c75f052f，基线 a5a3a7d8e，incident.md、design.md 与 M1-deadline
- review_mode: full
- mode_reason: 首轮，核对两个场景、实际装配与单一里程碑
- started_at: 2026-12-23T05:06:59+09:00
- completed_at: 2026-12-23T05:07:56+09:00
- duration: 57s

### Verdict

Approved（0 CRITICAL / 0 WARNING）

### Coverage 与证据

- 原始失败见 /private/tmp/win-six-fixed.i3IhDZTV/5.txt:1020–1021、1527–1536。整例 23,853 ms，prepare 墙钟差 23,836 ms。packages/dsh-integration/tests/evaluation-runtime.test.ts:205–227 在第 217 行先失败，未验证当次状态、模型调用、用量和退出。该日志无法定位迟到阶段。design.md:27–33 先采集阶段耗时、对照旧版和定向扰动，证据改指其他阶段时复审，避免把可构造的竞态写成该次历史故障的已证根因。
- 实际入口为 evals/memory/nano.ts 的 createNanoCandidate，经 nano-product.ts 和 evals/owner-chat-product.ts 装配 PA。evals/memory/runner.ts:34–40、95–110 对同一准备另设截止，超时会调用 close 并取回原操作回执。直接调用 prepare 的原回归应独立保留，不能用 runner 的清理宽限替代严格上界。Windows 预算 18,000 ms、全操作 [17,950, 21,000) ms，其他平台 8,000 ms、[7,950, 11,000) ms，整例 25,000 ms。单调时间从调用前量到返回，包含冷启动、真实阻塞与退出。修改墙钟和真实拖慢回收的反例分别检验误报与漏报。
- packages/dsh-integration/src/evaluation.ts:66–100、135–175、192–227 在初始化前登记所属实例，prepare 经独立评测 peer 发出，异常时读 usage.json 并写 failure.json，finally 等待 stop。client.ts:198–211 的 exit 回调关闭 stdio RPC，不能据此断言评测 peer 同时收到 EOF。rpc.ts:69–78、136–147 支持主动拒绝未决请求。由持有实例的 Memory 控制器处理已确认强杀路径、保留 exited 及 PA 与 socket 清理，比修改所有 RuntimeClient 的关闭语义更合适。正常 shutdown、自然退出、进程组和管道准入维持原状。没有引入跨包反向依赖或新协议。
- src/evaluation/runtime.ts:38–58（同包）记录子进程用量，不能用其 elapsedMs 或文件时间替代全操作计时。原测试的一次调用、incomplete、可读审计与用量文件、真实 PID 消失须同时成立。完整文件还覆盖模型额度耗尽后复用、并行实例取消与冷答复用（:192–203、230–271）。M1 先证伪再修改，单组无并行冲突。两端真实进程、Windows 2025 分支临时定向工作流与 Linux 既有 CI 分开记录，保留失败分母，不跑 Windows 全六片。
- evals/memory/README.md:30、71、78、113–114 与 packages/product-contracts/src/memory-evaluation.ts 的既有预算、回执、关闭契约不变。采用其他等效的在途请求结清方式也不影响两场景判定，no spec delta 合理。五端差异限于离线 Node 实测，未改模型输入、工具语义、随包 Skill、可见旅程或发布载体。独立代码审查配真实子进程证据适用，无需原型、录屏或迁移。此轮只审设计，尚未执行实现验收。

### 历史问题闭环

首轮，无历史问题。

### Issues

无。

### Recommendations

- **R1-R1** 诊断时可在 tests/fixtures/evaluation.ts:43 的挂起分支仅留无内容的进入标记。runtime.ts:47 在进入 provider 前已经递增并写入调用数，可用该标记独立区分准备请求和确实挂起的请求。
- **R1-R2** 复验时可让同一候选在截止时同步收到 close，模拟 runner.ts:38 的第二个取消来源，确认没有重复终止、丢失回执或提前释放下一轮。保留原用例对 prepare 直接返回时刻的独立约束。

### Author Resolutions

- R1-R1 accepted，使用无内容的 provider 进入标记，核对真实 PID。
- R1-R2 accepted，定向验证 runner 式重复取消与原 prepare 回执。保留直接 prepare 独立验证。

## Round 2

- reviewer: Codex /root/deadline_design，独立 Gate 2 复审
- target: 7eda0ee9173790c9f61e989409b049dabf0e7051，incident.md 新场景、design.md:37 与 M1 验收增量
- review_mode: delta
- mode_reason: 同一 prepare 的截止判断延伸到宿主封存和结果交付，原预算、共享接口、职责和里程碑分工未变
- retained_from: Round 1，保留原始 Windows 失败证据、五端范围、运行时边界、隔离与无录屏判断
- started_at: 2026-12-23T05:20:22+09:00
- completed_at: 2026-12-23T05:21:04+09:00
- duration: 42s

### Verdict

Approved（0 CRITICAL / 0 WARNING）

### Coverage 与证据

- 核对 /private/tmp/nano-1108-review.y8x8RN 的 full-review-head、probe.mts、probe.log。774a28c2a 到本轮受审版本只有设计和事件变化。探针先执行真实 product.snapshot，然后延迟返回。预算 8,000 ms，1,814.7 ms 进入，8,501.1 ms 返回，8,524.8 ms 交付 ready，包含 preparedRef，落盘结果也是 ready，PID 已退出。原有 full-review.log 的 11/11 覆盖不到此路径。本反例证明进程已回收仍可能误交付，不能推导历史 Windows 23,836 ms 的原因。
- packages/dsh-integration/src/evaluation.ts:78–99 在调用快照前写入运行时结果，之后还须等待停止、复制和最终写入。:173–185 在复制前已可清空 active，此时关闭 peer 无从撤销就绪结果。design.md:37 将交付检查放在持有本次操作和产物的控制器，联合取消标记与未经取整的单调耗时即可覆盖显式取消、定时器未调度及最后一次异步写入跨界。保留已接收的审计计数、清理未交付引用、保证落盘与返回一致，不必改动真实快照实现、通用 RPC 或评分。
- evals/memory/runner.ts:34–40 到期关闭后仍收取原 work 回执，:95–104 只有 ready 才进入答题。新增场景要求 incomplete 且不交付引用，与既有产品契约和 runner 兼容。原挂起模型与延迟 EOF 验证请求未结束的阶段，新增晚快照覆盖请求已经结束的阶段，正常短历史对照防止一律判为超时。M1 同时验收三组，保留实际退出、原完整操作上下界与外层超时。未新增模型可见行为、迁移、跨端改动或验收能力缺口。本轮审查设计与已有实验记录，修复后仍须独立复验。

### 历史问题闭环

- R1-R1 accepted，closed。tests/fixtures/evaluation.ts:43–45 的进入标记记录本次 provider PID，tests/evaluation-runtime.test.ts:253–261 与真实审计、用量和进程退出联合比对。
- R1-R2 accepted，设计层 closed。作者已纳入同步 close 的定向复验，直接 prepare 仍由 tests/evaluation-runtime.test.ts:236–262 单独测量。probe.mts 在操作返回后才 close，不能作为并发取消已通过的证据，实测结果留给实施验收。

### Issues

无。

### Recommendations

- **R2-R1** 晚归回归可同时检查本次审计目录的 receipt.json 与 prepared.json。仅检查返回对象或新写出的 failure.json 无法发现旧的 ready 收据残留。用原探针的一条消息检查非零导入数和零模型调用，避免默认空审计误通过。

### Author Resolutions

- R2-R1 accepted，真实晚快照用例同时核对 receipt.json、非零导入、零调用、prepared.json 不存在和进程已退出。
