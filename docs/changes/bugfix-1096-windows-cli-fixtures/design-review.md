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
