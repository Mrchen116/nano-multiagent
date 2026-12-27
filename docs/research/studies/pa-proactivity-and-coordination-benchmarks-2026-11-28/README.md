---
status: research-snapshot
recorded-at: 2026-11-28
nano-baseline: f17429e65 (local develop); e82150da2 (origin/develop)
source-baseline: HALO@696b8e8f3f2cb27b1b43583e15c4a6ba7827fd7a (arXiv:2610.39086); ClawArena@630efd8a0d1dc8189718226c7da158cbe4c2fe64 (arXiv:2604.04202, arXiv:2606.31174); MS-Eval@4c1bbd3dc0d736623bba563e56cfd8666f85daac (arXiv:2610.22869); collaborative-intelligence@6b2689952d8b6412eac41fd09caf8342c43d923c (arXiv:2611.02633); Pi-Bench@4f545be5d289b28ff022d2904d455007358ed3b7 (arXiv:2605.14678); ProactiveAgent@3fcf9beebe256b86871659fbb12541c41c9381b9 (arXiv:2410.12361); ProAgentBench (arXiv:2602.04482, HF:qv9n2xk7m1z8pt4/ProAgentBench); CooperBench@63b9d44d9f39a02fccf5bf0052db48a917a011fd (arXiv:2601.13295)
current-owner: evals/README.md
---

# PA 主动性与内部协调评测基准调研及 Nano 方案 — 2026-11-28

本研究包围绕 Personal Agent（PA）除长期记忆之外的另外两项核心难调能力——**① 派发任务与 Worker 协调**、**② 主动性的好坏与打扰控制**——对 2025–2026 年学术与开源社区最新评测基准进行仓库源码、Runner 与数据集级别核验，并结合 Nano 当前已落地的能力底座，给出零 AI 编故事、可对标业界、可直接驱动 Prompt / Skill 迭代优化的组合评测方案与短期高并发调优排期。

本文为带固定 commit 基线的研究快照，不覆盖任何 current spec。当前 Nano 的跨聊天协作、PA、主动调度与评测资产契约分别以 [`../../../specs/gateway/global-agent.md`](../../../specs/gateway/global-agent.md)、[`../../../specs/gateway/personal-agent.md`](../../../specs/gateway/personal-agent.md)、[`../../../specs/gateway/heartbeat-cron.md`](../../../specs/gateway/heartbeat-cron.md) 和 [`../../../../evals/README.md`](../../../../evals/README.md) 为准。

| 材料 | 作用 |
|---|---|
| [`research.md`](research.md) | 9 个外部开源评测基准核验对账、Nano 现有资产缺口诊断、PA 协调与主动防打扰组合评测方案及 5 天调优排期 |
