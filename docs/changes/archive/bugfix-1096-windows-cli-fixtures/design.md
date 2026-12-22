# bugfix-1096 跨平台 CLI 测试入口

对齐 [incident](incident.md)。

## Changelog

追加 M2。定向实跑发现与测试替身不同的进程退场竞态。根据 incident 的追加授权及 Windows 取证，M1 保持仅测试侧，M2 在 packages/cli-runtime 内修复。保留原有 CI、产品时限、确认后不重放与取消边界。

## 现状分析

### 涉及范围
apps/node/tests 的启动与模型探测，packages/cli-runtime/tests 的恢复、认证和 Dreaming 等直接启动，packages/dsh-integration/tests 的本机 Worker、委派、审批、插件与社交命令。

### 既有约束
M1 仅测试侧，M2 限 CLI 主引擎复用与 Dreaming 工作目录回收。保持包边界和所有业务断言。不改 CI、不加跳过、不全局延时、不用真实外部 CLI。

### 可复用能力
生产 worker-executable.ts 按 Windows 扩展名查找，cli-process.ts 在受控批处理启动前清除桥接变量。走原驱动，不在测试侧再实现查找与启动。

### 相关历史
bugfix-813 已打通 Windows Worker 批处理启动。此次使原先仅适配 POSIX 的替身也走此入口。

## 架构总览

各套件临时目录 → 仓库 tests 公共测试辅助函数 → 真实生产 spawn → Node 协议替身 → 既有 wire、PID、MCP 与审批断言。无新增生产依赖。

## 关键决策

- 统一由辅助函数返回可执行路径。POSIX 用引号保护绝对路径并 exec Node，Windows 写同目录 .cmd 调绝对 process.execPath 并以 %* 原样转发受控参数。脚本按 ESM/CJS 选择扩展，避免 Windows 误选无扩展旧文件，保留 argv 和退出码。认证探针的 shell 输出换为等价 Node 输出。
- 显式路径用返回值，裸名 PATH 按平台 delimiter 隔离替身并排除宿主同名 CLI，保留 Git 等必要工具。校验真实入口、路径空格和错误分支。用例结束恢复环境并回收进程与目录。
- 对批处理所走的 prompt 文件路径核对实际内容。秘密不进 argv，POSIX 保留 0600，Windows 读取真实 ACL 校验仅当前用户及可信系统管理主体可读。不得放宽为 Windows 仅检查文件存在。若真实进程或权限暴露产品问题，保留红灯与证据并报告。

## 接口与数据流

测试 helper 接收临时脚本路径与脚本或复用已落盘脚本，返回平台命令。按名测试在启动前布置私有 bin。子进程由原 RuntimeClient、CliMainRuntime、模型探针或工具入口创建。保留真实会话 ID、恢复失败不替换、停机杀进程、批准拒绝以及工具观测。以实际进程事件为同步条件。

### M2 主会话复用前核验退出

Windows 在 OS 确认进程消失和 Node 分发 exit/close 之间仍可能将空闲会话标成可用。CliProcess 提供仅用于选择复用及终止目标的退出判断，结合 exitCode、signalCode 和 Windows 已有 isProcessExited（只有 ESRCH 视为已退出）。CliMainRuntime.ensureLiveDriver 在每次复用前检查 slot.process，已退出则走既有 detachDriver、会话恢复和身份验证。终止前同样避免对已退出 PID 发 taskkill。保留协议 onMessage 对退出前缓冲的最后一帧处理，不把存在探测加到逐帧路径。保持活进程复用，写入后错误处理不变，杜绝 EPIPE 后重发。

### M2 Dreaming 工作目录的生命周期

每批 CLI 提炼、整合和修复共用一个临时目录。runStatelessCliTurn 透传已有 onSpawn，把尚在握手的进程也交给本批记录。使用实际 CliProcess.close() 的共享关闭结果，它等待已有进程树终止及管道关闭。仅当本批全部使用者结束后才 rmSync 自己的目录，关闭失败不得当作已释放。目录清理绑定单批、幂等，不能删其他批次。

正常 finally 等待同一清理任务并传播错误。强制结算路径发起同一清理，不以清理为条件延后原有强制回执，后台错误显式报告，保留原有 timer、取消和 ledger 单次结算保证。不新增全局等待或文件删除重试。若清理等待影响常规手动取消或已完成结果，保持现有上限并把未完部分交给同一有错误报告的异步清理。超时后不得重新开始提炼或发布。

### M2 反例与验收

- Windows 在真实 Node 进程退出、事件尚未分发时提交第二次输入。验证新 PID、会话续接、唯一第二请求和成功终态。另保留正常空闲退出、活会话复用、管道中断和崩溃后禁止重放的测试。
- 用可控关闭屏障延迟实际进程终止，验证超时回执与 busy 释放时目录仍存在。释放屏障后验证真实 PID 消失且目录移除，保留原有握手超时和后续健康批次用例。直接运行所有原 117 项及新增保护，复测之前失败的场景，按版本保留原始日志。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | 无浏览器变更 |
| Desktop (macOS) | platform-exempt | 无宿主变更 |
| Desktop (Windows) | platform-exempt | 不涉及安装或桌面宿主 |
| iOS | platform-exempt | 无原生或协议修改 |
| Node (macOS / Windows / Linux) | shared | 共享 Node 运行时；macOS 与 Windows 子进程实跑，Windows 额外验证原生退出窗口和目录占用，Linux 走 PR CI |

## 本次审查安排

| 编组 | 能力 | 阶段 | 问题与证据方法 |
|---|---|---|---|
| CLI | change-code-review | M1 | 对照基线、变更和原始 Windows 日志，独立核验可执行入口、环境隔离、真实协议与断言强度，复跑窄测 |
| 生命周期 | change-code-review | M2 | 独立核对实际进程退出顺序、目录释放、强制结算及权限和恢复不变量，查阅 Windows 原始日志并独立运行反例与窄测。 |

仅恢复已有运行保证，不新增用户旅程、产品画面、上下文选择或跨进程协议。实测原运行时与受控协议子进程，问题与模型回答无关，不调用外部模型，不录屏。

## 契约层增量 (delta-spec)

no spec delta。Gateway agent-capabilities、tool-approval 的引擎、凭据和审批保证不变，无生产接口或随包 Skill 变化。

## 风险与回退

避免宿主二进制污染、路径转义或 Windows 权限位误判。临时取证 workflow 仅自己的分支 push 触发，精确列出测试文件，交付前移除。M1 可回退测试改动，M2 可单独回退运行时与对应反例，原生产竞态将重现。

## 一次性部署迁移

无。

## Runbook for Reviewer

无常驻服务。Windows 断流对照须有 Python 3，Node 24.22.1 与 pnpm 11.7.0，冻结安装后 pnpm -r --if-present build，pnpm exec vitest run packages/cli-runtime/tests/main-engine-recovery.test.ts 或替换为其他受影响文件。Windows 通过 GitHub Actions windows-2025 定向复核各套件，检查实际失败明细及无新增跳过。保留 run 与提交定位。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-cli | CLI 测试入口 | 无 | 单组 | 上述三处 tests 和公共测试辅助函数 | [reviewer] 直接命令与按名发现均由受控子进程履约，反例仍失败，秘密权限、身份、审批、停止与清理无削弱。[worker] 定向 Windows 与本机窄测、契约生成检查、inventory 和归档门禁留证，移除取证工作流。 |
| M2-lifetime | CLI 生命周期 | M1 | 串行 | packages/cli-runtime 的 cli-process、cli-main-runtime、cli-dreaming-runner 及对应测试 | [reviewer] 已退出进程不误复用，未关闭的工作目录不提前删，原始握手、审批、停止与超时语义不变。[worker] 保留反例前后对照，Windows 原 117 项全过和新增保护、macOS 窄测、独立审查与归档门禁。 |

## M2 补验设计：明确区分回执与资源空闲

同一 PR 内恢复 M2 验收。原 119 项定向证据继续保留，组合实跑暴露了显式空闲等待与异步关闭脱节的问题。范围仍限 CliDreamingRunner 与原 watchdog 测试，既有模型信息、审批、回执和忙状态保证不变。

- 使用每个 runner 按 agentId 持有的待完成清理集合。当前批次需延迟清理时，在 run 返回前把已有的“所有进程 close 后删除目录”Promise 登记到集合，成功或失败均移除自身，空集合回收。失败保留明确报告，等待中的调用方应收到失败。多个已结算批次可能同时关闭，不允许覆盖前一批。同步完成的目录删除沿用原有抛错语义。
- whenIdle 先等已有运行结算，再等当时已登记的该助手清理任务。保留原有 close 内部时限，不以新增计时器或延时替代完成事件。run、busy、启动下一批、强制结算均不依赖显式等待。调用方核对 runtime.clock.advance 的实际 tick、whenIdle 链路，其他 agent 不阻塞。
- 先用真实子进程和受控 close 屏障证明旧 whenIdle 过早完成。增强现有屏障断言，放行前回执已交付而空闲等待尚未完成，放行后立即检查父子 PID 和目录。原超时 PID 反例仍在 whenIdle 后直接检查，握手及手动取消在测试夹具回收前明确等待空闲。不缩小测试范围，不改产品或测试时限，不改待测终止路径。
- 按原 M2 编组独立复审。windows-2025 走 119 项和延迟 taskkill 对照，分别记录结算、空闲、实际 PID 与清理结果。macOS 补窄测和既有逻辑时钟场景，组合六片留给其负责人。保留原失败证据，重新验证和归档后更新 PR。

### 逻辑时钟保持原结算语义

R3-W1 修正。本次增量也涉及 cli-main-runtime.ts 的逻辑时钟调用点。将现有仅等待 inFlight 结算、容忍该次运行失败的行为保留为 whenSettled(agentId)。runtime.clock.advance 仍按原顺序等待各助手 tick 与 whenSettled，不把工作目录释放带入时钟链路。显式 whenIdle(agentId) 在 whenSettled 后收齐该助手待完成清理，其他等待者互不影响。无对外协议变化。

验收用两个助手经过真实 runtime.clock.advance：A 已结算但关闭被屏障阻塞，B 应继续 tick 并得到其实际结果，时钟按原规则返回。显式等待 A 则应保持未完成，放行关闭后才完成。如 A 的目录清理失败，验证显式等待可见错误并有诊断，时钟仍能调度 B。不把别的助手目录或 PID 作为测试干预对象。
