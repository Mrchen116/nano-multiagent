# Windows CLI 测试替身设计审查

## Round 1

### Metadata

- reviewer 为独立 Gate 2 reviewer `/root/design`
- target 为 `f7b62702a0e1cbf8805505a38d3613904f1dd0ca`，覆盖 incident.md、design.md 全文及 M1-cli/.gitkeep
- review_mode 为 full
- mode_reason 为首次审查，需核对两条启动路径与对现有协议断言的影响
- started_at 2026-12-22T15:42:44Z
- completed_at 2026-12-22T15:43:51Z
- duration 67s

### Verdict

Approved

0 CRITICAL / 0 WARNING

### Coverage

- 现状与归因。核对 [Windows 基线](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783/job/157762927021) 原始日志，main-engine-recovery 失败 37/38，读取 wire 报 ENOENT，local-worker-drivers 失败 7/9，含 Worker codex not found on PATH，worker-models 失败 3/5。对照 `packages/cli-runtime/tests/main-engine-recovery.test.ts:19` 的 chmod 与 `packages/dsh-integration/tests/helpers/local-worker-cli.ts` 中无扩展名脚本及冒号拼接的 PATH，直接启动和按名称发现都需要适配。仅凭 wire 缺失或超时不能断定所有失败同因，设计要求在实际进程收包后重新归因，符合交接边界。
- 组装与职责。`apps/node/src/main.ts:573` 创建 CliMainRuntime，`packages/cli-runtime/src/runtime/cli-main-runtime.ts:2089`、`knowledge/cli-dreaming-runner.ts:312` 和 `packages/dsh-integration/src/local-workers/manager.ts:1369` 均走 openCliWorker。`packages/cli-runtime/src/drivers/drivers.ts:965-991` 分开处理显式路径和裸名查找。模型、认证及社交命令也分别在 `apps/node/src/worker-models.ts:246`、`packages/cli-runtime/src/drivers/auth-probe.ts:62`、`packages/dsh-integration/src/assets/social-tools.ts:109` 复用 spawnWindowsSafe。跨套件公共 helper 只生成测试文件与返回入口，避免每个包复制扩展名和包装规则，生产查找、转义、协议和进程树回收继续由已有驱动负责，符合包边界。
- 两个 Scenario 与设计决策。私有 bin、按平台分隔及排除宿主同名命令覆盖误调风险。Windows 批处理复用 worker-executable.ts 的参数限制和清除桥接变量逻辑。`drivers.ts:606-655` 在批处理下将指令和 MCP 配置交给文件，核对实际内容、秘密不进 argv、POSIX 0600 和 Windows ACL 能维持保护。原有真实 PID、会话复用与冲突拒绝、停机及撤权观测都在范围内。权限或停止缺陷单独留证，不可用降级断言消化。
- 契约与平台。已核对 Gateway 的 agent-capabilities 与 tool-approval，工具授权、模型输入和用户可观察行为无变更，no spec delta 成立，其他等价测试入口也无需写入产品契约。五端矩阵对 Node 三平台安排验证，其余端无变更。无安装包、跨组件用户旅程、界面决定或一次性迁移，单独代码审查、无需原型与录屏的安排适当。
- 范围与验收。单一 M1-cli 已有目录，无并行写入冲突。按 incident 的排除项执行，保留既有 CI 和全部业务断言。定向 windows-2025 取证、分支隔离与删除临时工作流，配合本机窄测、反例、独立复核、生成契约与 inventory 门禁，足以评估此次测试设施变更。本轮仅审设计，尚无修复后的实跑结论。

### 历史问题闭环

首轮，无历史问题。

### Issues

无。

### Recommendations

- R1-R1 `packages/dsh-integration/tests/external-worker-approval.test.ts:12` 以脚本 basename 判断 codex 和 agy。切换到 .cjs 后注意取回原逻辑名称，检查对应 release、reply 文件以及两种不同的审批帧。
- R1-R2 可将同名哨兵程序放在模拟的后备 PATH 中，核对其无调用记录，并对照原始失败文件列出定向复测结果，便于确认宿主隔离与测试覆盖。

### Author Resolutions

- R1-R1 accepted。按去掉 .cjs 的名称选择协议，保留双向审批结果核对。
- R1-R2 accepted。独立路径反例检查后备命令不执行，按文件对照 Windows 报告。

## Round 2

### Metadata

- reviewer 为独立 Gate 2 reviewer `/root/design`
- target 为 `3d2010140f19df66f7401ca96bf5eae177b51d8b`，复核 incident.md、design.md 全文、M1-cli 证据与新增 M2-lifetime 骨架
- review_mode 为 full
- mode_reason 为用户明确将两项实际运行时竞态纳入 1B，生产职责与 milestone 均已变化
- started_at 2026-12-22T16:43:50Z
- completed_at 2026-12-22T16:45:05Z
- duration 75s

### Verdict

Approved

0 CRITICAL / 0 WARNING

### Coverage

- M1 与归因。核对初始六片报告、M1-cli/evidence.md 及 review.md。保留原有 86 个失败项的逐文件对照，原始协议替身、隔离入口、真实 argv、ACL、身份与审批核验仍属 M1。Windows 第 8、9 次定向运行均在 `cli-dreaming-runner.ts:1385` 删除目录时发生 EPERM，分别涉及挂起上下文后的健康批次与握手超时，第 8 次另见空闲退出复用失败。早先一轮全绿不能覆盖后续复现。
- 主会话。[退出实验](https://github.com/Mrchen116/nano-multiagent/actions/runs/51111960925/job/157834375726) 中 PID 8148 在 exitCode 仍为 null 时已报 ESRCH，第二次 session/prompt 写入早于 exit 和 close。5152 的受控复现进一步记录 write EPIPE。`apps/node/src/main.ts:573` 组装的 CliMainRuntime 在 `runtime/cli-main-runtime.ts:1648,1904,2091,2511` 已有复用入口、进程引用和撤销旧回调及网关的路径。只在下一次发送前据退出事实选用既有恢复，维持原会话 ID 核验与发送失败不重放。沿用 `drivers/process-tree.ts` 的 ESRCH 判据，不把 EPERM 当退出，不在读帧路径丢弃尾帧。
- Dreaming。[关闭屏障](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112716969/job/157837044752) 中，5228 占用批次目录，7796 记录同一 cwd 和父 PID，删除失败后释放屏障时二者仍存活，随后才开始 taskkill。可证该顺序足以触发错误，不能外推所有历史 EPERM 的原因或默认配置的频率。该次日志还有 runner 回收孤儿进程的记录，修复后须独立证明进程与目录回收。
- 归属与关闭边界。`apps/node/src/main.ts:414,581` 将同一 runner 注入主运行时。`knowledge/cli-dreaming-runner.ts:424-461,649-679,923-975,1384-1386` 显示握手期间可先退出等待，强制结算与 finally 都可能删目录。Codex、Claude、ACP 分别在 `drivers/drivers.ts:262,656` 和 `drivers/acp-driver.ts:138` 转发 onSpawn，先于握手返回。CliProcess 负责进程关闭，runner 负责本批目录和单次结算。复用共享 close 的结果，按批收齐后再删，避免重复终止、吞掉错误或按时间猜测文件释放。关闭拒绝不得视为成功。原 watchdog、手动取消、强制回执和已完成结果保持独立于后台清理，不延长产品时限。
- 契约与审查。对照 `docs/specs/gateway/global-agent.md:666-670` 和 `agent-capabilities.md:1611-1631` 的主引擎续接与隔离沙箱保证。保留原有身份、恢复条件、上下文组装、模型可见回执和正式记忆提交规则，no spec delta 成立。五端矩阵将三系统 Node 运行时纳入验证，未改桌面容器、界面、跨组件旅程、工具语义、Prompt、模型可见状态字段或迁移。受控协议进程配合真实 Windows 进程和目录观测可直接判断竞态，无需外部账号、原型或录屏。
- 里程碑。M1 替身支持 M2 反例，两个 milestone 串行，职责与文件归属明确。保留排除项和原 CI，Windows 须覆盖原 117 项及新增反例，检查新旧 PID、唯一提交、忙状态、回执和事后目录删除，配合 macOS 窄测、独立代码审查与 PR 门禁。此轮只批准设计，尚未确认任何 M2 修复或归档条件。

### 历史问题闭环

- R1-R1，Author Resolution 为 accepted。复核 `external-worker-approval.test.ts:13` 取 basename 时移除 .cjs，保留按引擎区分的协议。closed。
- R1-R2，Author Resolution 为 accepted。核对第 9 次 Windows 日志中 codex.exe、claude.cmd、agy.bat 混装哨兵对照，隔离后缺失命令均查找不到，私有入口可解析。closed。

### Issues

无。

### Recommendations

- R2-R1 在屏障实验中分别记录批处理父 PID 和实际 Node 子 PID 退出，确认回收由被测运行时完成，避免将 runner 退出后的孤儿清理计为成功。
- R2-R2 同步检查正常提炼已完成但关闭尚在进行时的结果和账本，确保清理等待不会让 watchdog 另发超时回执。

### Author Resolutions

- R2-R1 accepted。关闭屏障覆盖父子 PID、实际工作目录和释放后删除，不依赖 runner 清理。
- R2-R2 accepted。覆盖正常结果与慢退出重叠，检查回执、强制边界和异步删除。
