---
status: research-snapshot
recorded-at: 2026-11-27
nano-baseline: edaf05e03 (local develop); c306fa3f6 (origin/develop)
source-baseline: linger@c8564edc98662f1d74620bddf9e54c53ef521b5b
current-owner: evals/README.md
---

# Linger（Another Me）记忆架构、公关叙事与内部评测拆解 — 2026-11-27

本研究包针对开源个人 Agent 项目 Linger（`simplexai-labs/linger`，核验提交 `c8564edc98662f1d74620bddf9e54c53ef521b5b`），对照其 2026 年 11 月外部通稿/首页宣传与仓库真实源码、提示词及内部评测脚本，拆解其三层记忆架构、主动性隐式规则学习、内部协作边界及评测工程方法，并提炼对 Nano PA 记忆与内部协作基线建设的借鉴与取舍。

本文为带固定 commit 基线的研究快照，不覆盖任何 current spec。当前 Nano 的记忆、PA 与评测契约分别以 [`../../../specs/gateway/agent-capabilities.md`](../../../specs/gateway/agent-capabilities.md)、[`../../../specs/gateway/personal-agent.md`](../../../specs/gateway/personal-agent.md) 和 [`../../../../evals/README.md`](../../../../evals/README.md) 为准。

| 材料 | 作用 |
|---|---|
| [`research.md`](research.md) | Linger 通稿宣传 vs 源码对账、三层记忆与保缓存机制、主动性学习、内部评测三件套及对 Nano 的行动启示 |
