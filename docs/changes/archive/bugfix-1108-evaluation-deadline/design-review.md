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

## Round 3

- reviewer: Codex /root/deadline_design，独立 Gate 2 复审
- target: b7c7afb5c7a270146b267b4d01ea568a15b0536d，incident.md 第四场景、design.md:41–43 和 M1 退出条件
- review_mode: delta
- mode_reason: 新反例限定在已取消的 Memory 准备退出后记账与清理，新增阶段观察。无共享接口、评分、时限或里程碑拆分变化
- retained_from: Round 1、Round 2。重新核对现有控制器和前三场景测试，保留预算、交付、五端与独立审查范围
- started_at: 2026-12-23T06:52:23+09:00
- completed_at: 2026-12-23T06:53:15+09:00
- duration: 52s

### Verdict

Approved（0 CRITICAL / 0 WARNING）

### Coverage 与证据

- /private/tmp/win-six-round4.8mGF5B4e/5.txt:726–735 的延迟 EOF 项返回 incomplete，单调时间 23,072.4988 ms、墙钟 23,073 ms。7b8aec459 至受审版相关评测代码未变。tests/evaluation-runtime.test.ts:282–297 先检查上限，后核对 PID、进入和计数。该次没有分段记录，不能判断超限发生于调度、退出、文件访问或宿主关闭。尤其不能据接近 5 秒的差值锁定 shutdown 看门狗，src/evaluation.ts:190–198 已对取消分支单独等待退出。
- /private/tmp/nano-1108-evidence/158062091882.txt、158062091260.txt 两组带阶段记录的定向 Windows 运行各 12 次，合计 24/24，操作区间 18,091.35–18,129.50 ms，退出确认至用量读取按日志最多 2 ms。该样本未复现组合失败，不能证明其原因或后续修复效果。
- 同目录 r4-local.py、r4-probe.mjs 和 r4-{normal,io,loop}.log 展示相同延迟 EOF 测试的三个独立过程。正常 8,070 ms 返回。四个 FIFO 打开操作占用工作线程时，8,001 ms 触发截止，8,011 ms 确认退出，13,053 ms 才读完 usage.json，13,103 ms 返回。阻塞事件循环时直到 13,053 ms 才触发截止，13,081 ms 返回。pool-baseline2.log 另录独立 stat 在释放后完成，13,031 ms 返回且 PID 已消失、调用一次。两种超界都有实证，设计只消除前一种可控等待，后一种仍须超界判失败。历史两次 Windows 样本均保持未定因。
- src/evaluation/runtime.ts:37–51 写入计数、进程号及请求文件路径，正文单独存放。src/evaluation.ts:161–169、190–211 的异步读、写、删除均可排队。由掌握退出状态和私有目录归属的 Memory 控制器限定同步操作，范围只含已确认退出后的两个小文件与临时控制目录，保留真实 PA 关闭、写入和清理错误。无需调大整个进程的线程池。慢盘仍可能阻塞同进程其他实例，验收保留并行隔离和正常异步路径。诊断只发布阶段，测量留在订阅方，未改模型可见信息、公共协议、宿主装配或发布载体。原审查能力、no spec delta 及无录屏判断仍适用。
- M1 的判别条件可实测。受控排队时须有真实 provider 进入，返回时 PID 已消失且回执与磁盘计数一致，返回须早于干扰释放，独立 stat 须在释放后才完成。保留不加干扰的 Windows 定向样本、常规及延迟 EOF、晚快照和真实事件循环阻塞的反例。Windows [17,950, 21,000) ms、其他平台 [7,950, 11,000) ms、整例 25 秒均不变。此轮复核设计和现有原始证据，未运行新实验，未判断实现通过。

### 历史问题闭环

- R2-R1 accepted，closed。tests/evaluation-runtime.test.ts:208–241 检查了真实晚快照、1 个会话和 2 条导入、零调用、receipt.json 非就绪、prepared.json 缺失与 PID 退出。

### Issues

无。

### Recommendations

- **R3-R1** 先在 prepare 返回时立即捕获单调耗时、进程状态与阶段副本，再读取诊断文件。出现缺文件时也保留已捕获的时间和顺序，避免诊断读本身受相同线程池影响。订阅只覆盖本用例并在 finally 解除。
- **R3-R2** failedAudit、stopRuntime 也被 answer 调用。将新增同步路径限定在本次准备的取消收尾，避免把普通异常、答题或正常封存一起改为同步。

### Author Resolutions

- R3-R1 accepted，阶段订阅限于实际准备调用，立即记录总时长、阶段和返回时的实际进程存活检查，保留全部原断言。
- R3-R2 accepted，按 run 的阶段与取消状态选择退出后本地收尾。正常路径和答题不改变文件处理方式。

## Round 4

- reviewer: Codex /root/deadline_design，独立 Gate 2 复审
- target: c44c7f26a5258f140029b6e8f585df8a4777ad65，incident.md 第五场景、design.md:46 与 M1 增量
- review_mode: delta
- mode_reason: 本轮只改变单个集成测试文件的用例根目录来源，实际数据库、计时、共享接口和交付边界不变
- retained_from: Round 3，保留前四场景的预算、进程回收、排队反例、交付与隔离要求。五端、审查能力和无迁移判断仍适用
- started_at: 2026-12-23T07:16:48+09:00
- completed_at: 2026-12-23T07:17:31+09:00
- duration: 43s

### Verdict

Approved（0 CRITICAL / 0 WARNING）

### Coverage 与证据

- /private/tmp/nano-1108-evidence/158071839012.txt、158071839554.txt 中，两个受控排队探针分别于 18,102 和 18,083 ms 返回，均早于独立 stat 完成，有一次调用且 PID 已消失。两机完整文件各 8/8，另计重复对照 22/24。158071839012.txt:802–843 中普通挂起和延迟 EOF 分别耗时 21,215.68、22,160.79 ms，从 auditWritten 到 productClosed 分别 3,192、4,042 ms。后者实际报 provider-entered 缺失，同时已记录操作超界，不能认定该次确实进入模型。src/evaluation.ts:207–220 的 productClosed 也覆盖等待退出、关闭通信，两段间隔无法单独定位到某个库。
- 核查同目录 158079965723.txt、158079966332.txt 的插桩、交叉顺序和实际 DBTIME 行。两机按相反顺序交替切换同一挂起测试根，每机每种根各 8 次，32/32。系统临时根三库打开合计 1,528–3,800 ms，整个关闭 75–2,213 ms。作业根打开合计 102–196 ms，关闭 10–12 ms。PA.stop 全部为 0–1 ms。这是两机同一代码在不同位置的实测差异，能支持优先用作业临时根。两盘的交叉样本均未超限，不能由此断定上轮两次或更早样本的唯一原因，也不能保证后续磁盘延迟有固定上界。
- packages/dsh-integration/src/evaluation.ts:225–235 从 options.root 派生各阶段目录，evals/owner-chat-product.ts:23–32、100 用该目录实际打开、关闭三库。tests/evaluation-runtime.test.ts 的各个 mkdtemp 共用作业提供的父目录即可保留随机隔离、真实 IO、锁、同步、快照和逐例清理。单独的短控制目录由运行时分配和清理，仍走原路径。未设置 RUNNER_TEMP 时保留本机默认行为，无需更改生产、全局环境、CI 或产品契约。
- M1 须在最终未插桩版本分开记录每台 Windows 的完整文件与各 6 对重复对照。核对实际作业根、生效的本机回退、并行隔离、真实进入、PID、用量与清理。保持 Windows [17,950, 21,000) ms 和整例 25 秒等原断言，不用复跑覆盖原失败。现有交叉对照只更换挂起用例的目录，不能代替全文件改动后的验收。本轮仅审设计和已有日志，未执行测试。

### 历史问题闭环

- R3-R1 accepted，closed。tests/evaluation-runtime.test.ts:282–307 对单次调用订阅阶段，结束即解除，先记录时间和阶段再读取进入标记、核对 PID 与用量。标记缺失的原始日志仍保留超界数值。
- R3-R2 accepted，closed。src/evaluation.ts:163–182、215–222 用取消状态与 prepare 阶段限定同步收尾，答题和正常操作保留原文件处理。

### Issues

无。

### Recommendations

- **R4-R1** 交付证据可分别记录用例数据根是否位于 RUNNER_TEMP 下、是否已清除该实例子目录，无需打印完整路径。区分运行时单独持有的短控制目录，避免把作业根变化描述成所有临时文件都已迁移。

### Author Resolutions

- R4-R1 accepted，使用作业临时目录的现场记录创建与回收数量。仅测试数据根改变，运行时短控制目录由控制器另行管理。
