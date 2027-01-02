# refactor-1251 Global 用户交互与执行方式解耦 — 技术方案

## Changelog

## 现状分析

[目标与场景](motivation.md)。基线 fe55f589a。DSH 的 global-mode.ts 将公开回复、内部协作和引擎细节混写，话题开场还允许跳过接单。CLI 的 runtime/prompt-builder.ts 独立描述 Native / Super，只有部分交付规则。两者都能派发外部话题执行者，但分别通过 local-workers/manager.ts 与 runtime/cli-workers.ts 构造指引，导致同一身份随主引擎改变行为。实际写锁、回执、个人授权、撤回及转交沿用宿主已有机制。

## 架构总览

沿用 SPEC.md 已允许的 @nano/cli-runtime 共享纯 TS 模块和根导出。两个适配器组装静态片段，不引入引擎间调用、配置或新的循环。四维独立：
1. 身份由既有 Global / PA 来源和授权提示确定，公共规则处理已授权、面向本人的请求及职责内主动事项。主动开展较大工作前在相关会话告知事项与预期结果，既定静默和受众限制优先，PA 非主人边界优先。
2. 公共交互覆盖简答、长任务告知、静默、追问、变化、停止、阻塞、私有草稿、回执和去重。按当前有权发言的角色选择主会话或话题投递。
3. 工作模式选 Native 自主组织或 Super 事项级委派。共用委派判断、带齐上下文、同一事项复用、业务验收和话题选择。仅在可委派时注入委派指引。
4. 引擎保留工具参数、可用运行时、原生限制和动态上下文。CLI 不提示 DSH 专有 list_runtimes、参数名和不可用能力。

## 关键决策

主 Agent 在长任务派发前按约定确认，直交也不例外。静默或已确认不再预告。发言前复核和拒绝优先，不能声称未发出的消息已送达。话题执行者先核对已有消息，处理自己新收到的长任务或未确认的事项，避免重复和泄露内部协作。交还或无权发言时仅内部报告。不开自动回执、不新增状态库。用单个 M1 同步生产路径和回归以免拆分期规则冲突。

## 接口与数据流

Consumer 为 Global / PA 根和绑定话题执行者。共享模块提供面向角色的沟通文本及按身份、模式、委派能力选择的工作指导，参数只接收稳定枚举和布尔值，不接收用户内容或运行时名称。DSH systemPrompt.section 与 CLI buildCliMainSystemPrompt 在既有 Global 分支消费，保留私有收尾和工具提示。话题文本接入 DSH 原生及外部、CLI 外部 Worker 的创建路径。内部子执行、普通后台及 SingleThread 不注入公开交付指导。

Context Lifecycle：静态层随既有会话创建与重建生效，不重复向每轮追加。现存热进程按原恢复机制，不假设立即换提示词。动态消息、记忆、工具清单与来源审查不变。检查重绑/交还的动态通知优先于静态指导，不假设未读已消费。避免把 DSH 整段复制到 CLI，保留身份授权与引擎特有约束，删除冲突或重复句。同步 nano-ongoing-work 随包正文，移除允许跳过长任务首响的冲突，保留静默和已确认例外。按实际工具 schema 传参，移除硬编码的 DSH 参数示例。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | shared | 原会话收取普通消息，无协议变化 |
| Desktop (macOS) | shared | 复用 Web 消息流 |
| Desktop (Windows) | shared | 复用 Web 消息流 |
| iOS | platform-exempt | 既有普通消息与话题协议、状态和提醒不变，无客户端新语义 |
| Node (macOS / Windows / Linux) | shared | 两主引擎的 TS 装配矩阵与依赖边界 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| A | 各组合规则是否齐全且不扩权、无冲突、无重复、交还安全 | agent-context-review 设计与实施，change-code-review 实施 | 下述输入、轨迹和矩阵共用同一受审提交 |
| A | 用户收到什么、顺序及身份是否一致 | product-journey-review 实施 | 同一真实模型旅程的会话与工具回执 |

## 契约层增量 (delta-spec)

no spec delta。沿用 gateway/global-agent.md 的简单请求、真人长任务、过程更新、持续执行、Native 对外回复、完整事项与话题直交条款及 personal-agent.md 授权边界。修正指导偏差，无新用户配置或可观察保证。

## 风险与回退

提示增长、原生工具差异、持有者交接时重复回复。按角色裁剪并验证负例，保留宿主裁决。无一次性迁移，回退本单并重新建立验证会话。

## Runbook for Reviewer

1. 先构建依赖，运行两包受影响 Vitest、类型检查和 tests/contract/test_runtime_dependency_contract.py。逐个检查 DSH、Codex、Claude、Antigravity、自定义 ACP × Native/Super × Global/PA 的生产装配；反查内部、单线程、无委派和话题分支。对照旧版冲突、工具可见性和模式专用文本。
2. 按 docs/development/worktree-runtime.md 用隔离端口、身份、临时 workspace 和测试 IM 启停。用代表性真实模型通过 Native 与 Super 对话发起长任务、追问、静默和简单请求，追踪首条公开消息、主要工具或委派、话题接续、交还与最终回执，复核 PA 非主人和可恢复失败。覆盖职责内主动事项及既定静默负例。按 docs/development/journey-recording.md 在同一隔离 Web IM 现场从发出长任务录到接单、话题接续和交付，停止录制、核对回放后再回收，录屏仅本地保存。另检查 nano-ongoing-work 加载后的下一请求、真实工具顺序与会话消息，使用本地脱敏定位符记录提交、轮次和局限，不提交日志。缺真实证据标为 inconclusive，保持 active。结束回收本轮资源。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 统一用户交互与工作组织指导 | 无 | 单组 | packages/cli-runtime 与 packages/dsh-integration 的主会话、话题执行者与测试，packages/personal-assistant 的 nano-ongoing-work 技能 | [reviewer] motivation 全部场景在适用组合保持，核对真实输入和交付顺序。[worker] 生产装配矩阵、隔离负例、话题持有/释放、类型和依赖契约通过，提交可复核的代表性真实旅程证据或明确阻塞。 |
