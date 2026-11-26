---
status: research-snapshot
recorded-at: 2026-11-26
nano-baseline: 5dbfdb5c0
source-baseline: linger@c8564edc; muse-agent@1b6f936124; persona@9fa6477345; persona-extensions@f08a0d19e7; openclaw@0dfea099d6f
current-owner: pending-adoption
---

# Personal Agent 用户背景 Context 来源与微信获取边界研究 — 2026-11-26

本研究包对比 Nano Personal Agent（基线 `5dbfdb5c0`）与外部代表性个人助手项目（Linger、Meta Muse、Instinct、Persona 及其扩展生态、OpenClaw）获取用户背景 Context 的渠道、冷启动导入、跨设备感知与后台沉淀机制，并专项记录个人微信（WeChat）上下文获取的技术路线、风控检测实况与安全红线。

这是带源码与社区实证基线的研究快照，不覆盖任何 current spec。其中官方 iLink 微信通道已进入独立变更单元（`feat-794-wechat-channel`），其余候选能力待后续逐项对齐立项。

| 材料 | 作用 |
|---|---|
| [`research.md`](research.md) | 七大维度外部项目 Context 来源全景对比、关键机制拆解与 Nano 演进候选 |
| [`wechat-context-and-risk-analysis.md`](wechat-context-and-risk-analysis.md) | 微信 Context 获取路线（iLink、CUA/无障碍、虚拟机、本地 WCDB 数据库解密、系统旁路）的可行性与封号风控实证记录 |
