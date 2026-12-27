# Windows 原生夹具设计审查

## Round 1

### Metadata

- reviewer: Codex /root/design，独立 Gate 2
- target: 2a640ed7b，基线 2e9325081，incident.md、design.md、M1-fixtures/.gitkeep
- review_mode: full
- mode_reason: 首轮核对两个 Requirement、原始故障、平台保证和 M1 证据范围
- started_at: 2026-12-23T00:42:33+09:00
- completed_at: 2026-12-23T00:43:31+09:00
- duration: 58s

### Verdict

Approved (0 CRITICAL / 0 WARNING)

### Coverage 与证据

- 逐条核对 Actions 51091637783 各 job 的 FAIL 记录。157762927455 第 1731–1785 行为 15 个模型用例，首例直接报 d: 协议不支持，其余出现 boundary 会话不存在。157762927069 第 1226–1395 行为 7 个轨迹用例，含相同协议错误和 requests.jsonl 缺失，第 981–993 行为 3 个 owner marker 超时。157762927167 第 1108–1109 行为图像适配器未注册。合计 26，间接症状仍须 Windows 复测归因。
- 原生运行时。packages/dsh-integration/tests 下 model-fallback.test.ts:31,138、trajectory-runs.test.ts:23、codex-approval-native.test.ts:167 和 configuration-inspector.test.ts:149 都把本地绝对路径插入生成的 ESM 源码。生成器转换文件 URL 仍由 Node 加载原公开包及编译后 client，保留用户给定的四文件范围、真实运行时和隔离 home。model-fallback.test.ts:266–280 的效果文件与二次 observe 要分开处理，诊断失败不能盖住首次失败。模型切换与禁止切换、单次工具效果、冷恢复因果关系及图像 full/delta/full 与 [1,2,1] 请求数均有原断言可直接复验。
- 进程恢复。apps/node/src/main.ts:305–309 构造并初始化同一 Inspector。packages/dsh-integration/src/client.ts:134–166 限 POSIX 加载监视器，configuration-inspector.ts:472–478 先终止再删目录，:799–827 恢复时核对身份，:849–868 和 packages/cli-runtime/src/drivers/process-tree.ts:74–76 确认 Windows 实际执行 taskkill /t /f。故可在独立 owner 的删目录前暂停，保持真实终止。另两场景只强杀 owner，POSIX 重启前检查两 PID，Windows 通过真实 initialize 后再次核对两 PID、租约回收及新检查。未确认后代退出必须判失败，即便目录已空。仅 PID 复用例可模拟进程发现，正反身份判断和无关进程存活仍需保留。
- 架构与契约。SPEC.md:9–11、gateway/agent-capabilities.md:119–121,1296–1314 支持既有职责与 POSIX 无需重启的保证。测试 URL 序列化复用 Node 能力，进程恢复沿用生产入口，无须新增跨包接口。模型信息、审批、轨迹和发布载体均无行为变更，no spec delta、五端矩阵、无迁移及无界面原型或录屏均适用。独立代码审查与原生执行证据足以覆盖此次测试修复。
- M1 单一里程碑及空骨架和范围一致。实施后用 macOS 与分支隔离的 windows-2025 跑完整四文件，核对测试名、退出码和原始日志，移除临时工作流。不得用延时、跳过、测试先杀后代或改生产逻辑达成通过。真实回收失败须保留证据并单独移交。本轮未执行实现验收。

### 历史问题闭环

首轮，无历史问题。

### Issues

无。

### Recommendations

- R1-R1 configuration-inspector.test.ts:222 原有 Windows skipIf。最终除核对 26 个失败名称外，单列 PID 复用用例执行结果，确认该例在 Windows 实跑。

### Author Resolutions

- R1-R1 accepted。核实原 shell 快照只适用于 POSIX，M1 将替换其进程发现输入并在两平台单列结果。原设计已涵盖，受审产物不变。
