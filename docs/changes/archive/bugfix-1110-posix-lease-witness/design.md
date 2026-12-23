# POSIX 租约身份边界的真实验证

对齐 incident.md v1

## Changelog

## 现状分析

apps/node/src/main.ts 启动调用 initialize，capability-requests.ts 使用 inspector.inspect。configuration-inspector.ts 恢复读取 lstat 和进程组，要求无标记、无其他组员且进程严格更新才回收失主目录。initialize 缓存首次结果。当前测试固定等待但不核实实际 lstart。

## 架构总览

仅改 packages/dsh-integration/tests/configuration-inspector-recovery.test.ts 与本单材料。沿用真实 Inspector、物理目录、独立进程组和原 15 秒保护，不改变生产实现和常规 CI。

## 关键决策

- 在真实租约路径创建文件，读取实际创建时间。使用有界轮询观察新启动的 POSIX ps 自身 lstart，LC_ALL=C 且有命令时限，过界后再创建唯一长期存活的无关 Node 子进程。复核这一个 PID 的 lstart 及最终文件时间，无法证明则失败。只轮询前置时钟，绝不重试恢复来选绿。
- 在同一文件写入真实 PID。先将 mtime 设为同一进程的整秒出生时间，复核等号，要求临时 Inspector 返回 catalog_cleanup_failed、租约留存、PID 存活。随后回拨 mtime 并核对 max(birthtime,mtime) 严格更早，使用不同 Inspector 再验证原正例，避免误复用已缓存的启动结果。
- 只终止测试自行创建的子进程，等待退出并保留错误。保留原成功计数、清空、存活、真实目录检查和最终释放断言。用真实 Linux 启动时间和旧夹具取证，不改变生产时限和组身份。反向改动严格大于为大于等于应被拒绝。

## 接口与数据流

测试准备物理租约、真实进程和时间证据 → initialize → 原生 ps 与进程组核对 → 保留或回收 → 真实 inspect。无 API、权限、模型信息或持久化变更。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证 |
|---|---|---|
| Web | platform-exempt | 无接口或 UI 变化 |
| Desktop (macOS) | platform-exempt | 无宿主改动，底层 POSIX 实测 |
| Desktop (Windows) | platform-exempt | Windows CIM 分支和相邻测试保留 |
| iOS | platform-exempt | 无移动端影响 |
| Node (macOS / Windows / Linux) | shared | macOS 与 Ubuntu 真实进程验证，Windows 既有分支不变 |

## 本次审查安排

| 审查编组 | 问题 | 能力与阶段 | 证据 |
|---|---|---|---|
| 进程与租约 | 有效反例、原断言、时间边界、无误杀及回收 | change-code-review 实施后 | 原始作业、实际 PID 和文件证据、反向验证、窄测及门禁 |

## 契约层增量 (delta-spec)

gateway/agent-capabilities 的无法确认则保留、后续恢复并释放保证不变，no spec delta。无用户旅程、模型输入或安装载体改动，无需录屏。

## 风险与回退

系统时钟异常或进程探测失败应给出失败信号。保留证据，不将判据不明变为通过。可单独回退测试。

## 一次性部署迁移

无。

## Runbook for Reviewer

Node 24.22.1，pnpm 11.7.0，冻结安装并构建 @nano/dsh-integration...，执行 pnpm exec vitest run --maxWorkers=1 --reporter=verbose packages/dsh-integration/tests/configuration-inspector-recovery.test.ts。原始证据在 /private/tmp/nano-1110-evidence。仅本单分支可临时运行 Ubuntu 定向取证，交付删除临时工作流。无业务外网或常驻现场。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 文件范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 真实边界 | 无 | A | 上述回归测试与本单 | [reviewer] 同一无关 PID 在两条分支均存活，保留、清理、后续检查符合契约。[worker] Linux 与本机、旧错及反例、契约与归档门禁。 |
