---
status: partially-adopted
recorded-at: 2026-12-08
nano-baseline: 74bd3cade
source-baseline: genglinliu/PMBench@e1093c470c8981daf522d4ef047a7c3a71e077d7; Pro-Memory (arXiv:2611.05731)
current-owner: evals/halo/README.md (adopted shared evaluation wiring infra); PM-Bench suite itself rejected
---

# PM-Bench 前瞻性记忆评测拆解与 Nano 适用性裁决 — 2026-12-08

本研究包记录在评估 `feat-885`（PA 主动性升级：前瞻性条件等待、五态判断、超时静默过期、压缩后 `<active-task-checklist>` 恢复与冷热记忆分层）的评测方案时，对 `genglinliu/PMBench`（commit `e1093c47`）上游模拟协议、原始数据形态与评分机制的源码级拆解，以及**为什么不将 PM-Bench 作为 Nano Personal Assistant 长期评测集接入**的明确裁决。

- **未采纳（Rejected）**：不将 `PM-Bench`（以及同论文提及的桌面活动流基准 `ProactiveBench`）作为 `evals/` 下的长期可执行评测套件合入主分支。
- **已采纳（Adopted，见 `feat-889`）**：调研和原型验证过程中暴露出的真实评测底座缺口已直接沉淀为通用基础设施：
  1. `apps/im-server` 的离线 `EvaluationChat` 逻辑时钟注入（`ctx.now` / `setLogicalNow` / `TaskGraphService` 时钟注入 / 放宽 `validateWait` 返回契约）；
  2. `evals/halo/service.ts` 补齐 `onGatewayFrame`（`task.execution.changed`）、`taskRuntimeHooks.validateWait`、`taskExecution.useClock` 与 `expireDueEventCues`；
  3. `packages/dsh-integration` 的原生 `rolloverWindow` 压缩换窗 RPC、按轮预算重置与独立 `approvalUsage` 统计。

| 材料 | 作用 |
|---|---|
| [`research.md`](research.md) | PM-Bench 上游 Virtual Week 模拟机制、原始样例、裸 JSON 回路与评分器拆解，不适用 Nano PA 的四条核心原因，以及面向 `feat-885` 的真实人话主动性评测替代方向 |
