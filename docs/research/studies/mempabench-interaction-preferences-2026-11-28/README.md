---
status: research-snapshot
recorded-at: 2026-11-28
nano-baseline: edaf05e03 (local develop); c306fa3f6 (origin/develop)
source-baseline: mempabench@45dea874cc5cf9dad4bec5646cd2456eaab5bc3a (arXiv:2610.30485)
current-owner: evals/README.md
---

# MemPABench 交互偏好记忆基准拆解与 Nano 适配取舍 — 2026-11-28

本研究包针对个人 Agent 交互偏好记忆评测基准 MemPABench（`mempabench/mempabench`，核验提交 `45dea874cc5cf9dad4bec5646cd2456eaab5bc3a`，论文 `arXiv:2610.30485` *Why Bother Me Again? Benchmarking Personal Agent Memory for Interaction Preferences*），拆解其 14 维交互属性矩阵、四条核心实验发现与源码成因、原装 Harness（`nanobot` fork + `IX_` 渲染器）的接入边界，并记录对 Nano PA 文档记忆（`Dreaming`）与评测体系的具体取舍。

本文为带固定 commit 基线的研究快照，不覆盖任何 current spec。当前 Nano 的记忆、PA 与评测契约分别以 [`../../../specs/gateway/agent-capabilities.md`](../../../specs/gateway/agent-capabilities.md)、[`../../../specs/gateway/personal-agent.md`](../../../specs/gateway/personal-agent.md) 和 [`../../../../evals/README.md`](../../../../evals/README.md) 为准。

| 材料 | 作用 |
|---|---|
| [`research.md`](research.md) | MemPABench 评测机制、四条核心实验结论与源码归因、不接原装 Harness 的三项硬冲突及对 Nano 的吸收方案 |
